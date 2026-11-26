"""Provisiona RTD sem copiar segredos em argumentos, logs ou arquivos em claro."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener
from uuid import uuid4

RAIZ=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(RAIZ))

from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization
from backend.app.database import conectar, preparar_banco, fechar_pool
from backend.app.seguranca_web import registrar_auditoria_cursor
from backend.app.servicos.rtd_provisionamento import (
    assinar, abrir_envelope, consumir_envelope_cursor, salvar_credencial,
    arquivo_credencial, limpar_autorizacoes_cursor,
)
from scripts.worker_operacional import carregar_env


class SemRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


def validar_origem(origem):
    partes=urlsplit(origem)
    if (partes.scheme!='https' or not partes.hostname or partes.username or partes.password
            or partes.query or partes.fragment or partes.path not in ('','') or partes.port not in (None,443)):
        raise ValueError('Informe a origem HTTPS exata do Analisador RGI, sem caminho ou credenciais.')
    return origem.rstrip('/')


def solicitar_liberacao(origem,dados,*,abrir=None):
    origem=validar_origem(origem)
    corpo=json.dumps(dados,sort_keys=True,separators=(',',':')).encode()
    pedido=Request(origem+'/api/integracoes/executor/rtd/provisionamento',data=corpo,method='POST',headers={
        'Content-Type':'application/json','Accept':'application/json',
        'Authorization':assinar(corpo),'User-Agent':'AnalisadorRGI-Executor-Provisionamento/1',
    })
    abrir=abrir or build_opener(SemRedirect()).open
    try:
        with abrir(pedido,timeout=45) as resposta:
            dados=json.loads(resposta.read(4097))
            if dados.get('ok') is not True:raise RuntimeError('Provisionamento não confirmado.')
            return dados
    except HTTPError as erro:
        raise RuntimeError(f'O servidor não liberou o provisionamento (HTTP {erro.code}).') from None
    except (URLError,TimeoutError,OSError,ValueError):
        raise RuntimeError('Sem confirmação do servidor. O POST não será repetido; conferir o registro de autorização.') from None


def provisionar(origem,ambiente,*,destino=None):
    if os.name!='nt':raise RuntimeError('Execute no mesmo usuário Windows da tarefa do executor.')
    origem=validar_origem(origem)
    if ambiente not in ('producao','homologacao'):raise ValueError('Ambiente inválido.')
    privada=rsa.generate_private_key(public_exponent=65537,key_size=3072)
    publica=privada.public_key().public_bytes(serialization.Encoding.PEM,serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    impressao=hashlib.sha256(publica.encode()).hexdigest()
    ident=uuid4();desafio=secrets.token_hex(32)
    with conectar() as con,con.cursor() as cur:
        limpar_autorizacoes_cursor(cur)
        cur.execute('''INSERT INTO rtd_provisionamentos_aeri(id,maquina,chave_publica,impressao_publica,desafio_hash,ambiente)
            VALUES (%s,%s,%s,%s,%s,%s)''',(ident,socket.gethostname()[:120],publica,impressao,hashlib.sha256(desafio.encode()).hexdigest(),ambiente))
        registrar_auditoria_cursor(cur,None,'rtd_provisionamento_autorizado','sucesso',recurso=str(ident),
            detalhes={'ambiente':ambiente,'impressao_publica':impressao})
        con.commit()
    try:
        # Se perder a resposta, tenta SOMENTE consumir o envelope já emitido.
        falha=None
        try:solicitar_liberacao(origem,{'id':str(ident),'desafio':desafio,'impressao_publica':impressao})
        except RuntimeError as erro:falha=erro
        try:
            with conectar() as con,con.cursor() as cur:
                envelope,ambiente_recebido=consumir_envelope_cursor(cur,ident,desafio)
                registrar_auditoria_cursor(cur,None,'rtd_provisionamento_consumido','sucesso',recurso=str(ident))
                con.commit()
        except ValueError:
            if falha:raise falha
            raise RuntimeError('Autorização indisponível ou já utilizada.') from None
        if ambiente_recebido!=ambiente:raise RuntimeError('Ambiente divergente.')
        dados=abrir_envelope(privada,ident,ambiente,envelope)
        # Apenas GET de cartórios: nenhuma notificação, upload ou pagamento.
        from backend.app.servicos.rtd_cliente import ClienteRTD
        cartorios=ClienteRTD(token=dados['token'],ambiente=ambiente).cartorios('GO','Morrinhos')
        if not cartorios:raise RuntimeError('A consulta de validação não retornou cartórios; credencial não instalada.')
        salvar_credencial(dados,instalacao=destino)
        with conectar() as con,con.cursor() as cur:
            registrar_auditoria_cursor(cur,None,'rtd_provisionamento_instalado','sucesso',recurso=str(ident),
                detalhes={'ambiente':ambiente,'consulta_validada':True})
            con.commit()
        return {'instalado':True,'ambiente':ambiente,'protecao':'DPAPI CurrentUser','consultaRTD':'ok','notificacoesEnviadas':0}
    finally:
        # Revoga trabalho incompleto, inclusive se o HTTP confirmou tarde.
        with conectar() as con,con.cursor() as cur:
            cur.execute("""UPDATE rtd_provisionamentos_aeri SET envelope=NULL,estado='CANCELADO'
                WHERE id=%s AND estado IN ('AUTORIZADO','LIBERADO')""",(ident,))
            con.commit()
        privada=None;desafio=None


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--destino',type=Path,required=True)
    parser.add_argument('--origem',default='https://aeri-two.vercel.app')
    parser.add_argument('--ambiente',choices=('producao','homologacao'),default='producao')
    parser.add_argument('--aplicar',action='store_true')
    args=parser.parse_args()
    destino=args.destino.resolve()
    if not (destino/'.env').is_file():raise ValueError('Informe a instalação configurada do executor.')
    carregar_env(destino/'.env');carregar_env(destino/'.env.buscas.local')
    validar_origem(args.origem)
    if not args.aplicar:
        print(json.dumps({'previa':True,'arquivoProtegido':str(arquivo_credencial(destino)),'ambiente':args.ambiente,'envPreservado':True}))
        return
    preparar_banco()
    print(json.dumps(provisionar(args.origem,args.ambiente,destino=destino)))


if __name__=='__main__':
    try:main()
    except Exception as erro:
        # Não imprimir traceback, locals, corpos ou mensagens de bibliotecas.
        codigo=str(erro) if isinstance(erro,RuntimeError) else type(erro).__name__
        print('Provisionamento não concluído: '+codigo)
        raise SystemExit(1)
    finally:fechar_pool()
