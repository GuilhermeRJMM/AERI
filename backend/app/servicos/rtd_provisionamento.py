"""Provisionamento pontual RTD; segredo nunca é resposta HTTP ou arquivo em claro."""
import base64
import ctypes
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
from uuid import UUID

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

DOMINIO=b'AnalisadorRGI:RTD:provisionamento:v1'


def _b64(valor):
    return base64.b64encode(valor).decode('ascii')


def _deb64(valor):
    if not isinstance(valor,str) or len(valor)>64*1024:
        raise ValueError('Envelope inválido.')
    return base64.b64decode(valor,validate=True)


def _aad(ident,ambiente):
    if ambiente not in ('producao','homologacao'):
        raise ValueError('Ambiente inválido.')
    return DOMINIO+b'\n'+str(UUID(str(ident))).encode()+b'\n'+ambiente.encode()


def _segredo():
    segredo=os.getenv('AERI_CONTRATOS_ENCRYPTION_KEY') or os.getenv('AERI_BUSCAS_HMAC_KEY')
    if not segredo or len(segredo)<32:
        raise ValueError('Integração indisponível.')
    return hmac.new(segredo.encode(),DOMINIO,hashlib.sha256).digest()


def assinar(corpo):
    return 'RTD-Provisionamento-v1 '+hmac.new(_segredo(),corpo,hashlib.sha256).hexdigest()


def conferir_assinatura(corpo,assinatura):
    return bool(re.fullmatch(r'RTD-Provisionamento-v1 [a-f0-9]{64}',str(assinatura))
                and hmac.compare_digest(assinar(corpo),assinatura))


def chave_publica(pem):
    if not isinstance(pem,str) or len(pem)>1500:
        raise ValueError('Chave pública inválida.')
    chave=serialization.load_pem_public_key(pem.encode('ascii'))
    if not isinstance(chave,rsa.RSAPublicKey) or chave.key_size!=3072:
        raise ValueError('Chave pública inválida.')
    return chave


def _validar_credencial(dados):
    if (not isinstance(dados,dict) or set(dados)!={'ambiente','token'}
            or dados['ambiente'] not in ('producao','homologacao')
            or not isinstance(dados['token'],str) or not 1<=len(dados['token'])<=32768
            or any(not 33<=ord(c)<=126 for c in dados['token'])):
        raise ValueError('Credencial indisponível.')
    return dados


def selar(pem,ident,ambiente,token):
    dados=_validar_credencial({'ambiente':ambiente,'token':token})
    publica=chave_publica(pem)
    aad=_aad(ident,ambiente)
    chave=AESGCM.generate_key(bit_length=256)
    nonce=os.urandom(12)
    cifrado=AESGCM(chave).encrypt(nonce,json.dumps(dados,separators=(',',':')).encode(),aad)
    encapsulada=publica.encrypt(chave,padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=aad))
    envelope={'versao':1,'chave':_b64(encapsulada),'nonce':_b64(nonce),'dados':_b64(cifrado)}
    envelope['mac']=_mac_envelope(envelope,ident,ambiente,publica)
    return envelope


def _mac_envelope(envelope,ident,ambiente,publica):
    # Cifrar para uma pública não autentica o remetente. Domínio de RESPOSTA
    # separado da assinatura do POST; vincula destinatário e todo o envelope.
    identidade=publica.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
    chave=hmac.new(_segredo(),b'resposta-envelope:v1',hashlib.sha256).digest()
    corpo=json.dumps({k:v for k,v in envelope.items() if k!='mac'},sort_keys=True,separators=(',',':')).encode()
    return hmac.new(chave,_aad(ident,ambiente)+hashlib.sha256(identidade).digest()+corpo,hashlib.sha256).hexdigest()


def abrir_envelope(privada,ident,ambiente,envelope):
    if not isinstance(envelope,dict) or set(envelope)!={'versao','chave','nonce','dados','mac'} or envelope['versao']!=1:
        raise ValueError('Envelope inválido.')
    if not isinstance(envelope['mac'],str) or not hmac.compare_digest(_mac_envelope(envelope,ident,ambiente,privada.public_key()),envelope['mac']):
        raise ValueError('Remetente do envelope não confirmado.')
    aad=_aad(ident,ambiente)
    chave=privada.decrypt(_deb64(envelope['chave']),padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=aad))
    dados=json.loads(AESGCM(chave).decrypt(_deb64(envelope['nonce']),_deb64(envelope['dados']),aad))
    if dados.get('ambiente')!=ambiente:
        raise ValueError('Ambiente divergente.')
    return _validar_credencial(dados)


def _dpapi(conteudo,proteger,vinculo=None):
    if os.name!='nt':
        raise OSError('O armazenamento de credenciais requer Windows DPAPI.')
    from ctypes import wintypes
    class Blob(ctypes.Structure):
        _fields_=[('tamanho',wintypes.DWORD),('dados',ctypes.POINTER(ctypes.c_ubyte))]
    def blob(valor):
        memoria=ctypes.create_string_buffer(valor,len(valor))
        return Blob(len(valor),ctypes.cast(memoria,ctypes.POINTER(ctypes.c_ubyte))),memoria
    entrada,memoria=blob(conteudo)
    entropia,memoria_entropia=blob(DOMINIO+(b'\n'+vinculo.encode() if vinculo else b''))
    saida=Blob()
    biblioteca=ctypes.WinDLL('crypt32',use_last_error=True)
    nome='CryptProtectData' if proteger else 'CryptUnprotectData'
    funcao=getattr(biblioteca,nome)
    funcao.argtypes=[ctypes.POINTER(Blob),ctypes.c_void_p,ctypes.POINTER(Blob),ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(Blob)]
    funcao.restype=wintypes.BOOL
    # 1 = UI_FORBIDDEN. NÃO usa LOCAL_MACHINE: somente este usuário Windows.
    if not funcao(ctypes.byref(entrada),None,ctypes.byref(entropia),None,None,1,ctypes.byref(saida)):
        raise OSError('Não foi possível proteger/acessar a credencial deste usuário Windows.')
    try:
        return ctypes.string_at(saida.dados,saida.tamanho)
    finally:
        liberar=ctypes.WinDLL('kernel32',use_last_error=True).LocalFree
        liberar.argtypes=[ctypes.c_void_p];liberar.restype=ctypes.c_void_p
        liberar(saida.dados)


def proteger_windows(conteudo,vinculo=None):
    return _dpapi(conteudo,True,vinculo)


def desproteger_windows(conteudo,vinculo=None):
    return _dpapi(conteudo,False,vinculo)


def vinculo_instalacao(instalacao=None):
    raiz=Path(instalacao).resolve() if instalacao is not None else Path(__file__).resolve().parents[3]
    db=urlsplit(os.getenv('POSTGRES_URL') or os.getenv('DATABASE_URL') or '')
    # Não inclui senha: rotacioná-la não deve misturar/invalidar a instalação.
    identidade=os.path.normcase(str(raiz))+'\n'+(db.hostname or '')+'\n'+str(db.port or '')+'\n'+db.path
    return hashlib.sha256(identidade.encode()).hexdigest()


def arquivo_credencial(instalacao=None):
    return Path(os.getenv('LOCALAPPDATA') or Path.home())/'AnalisadorRGI'/'rtd-credenciais'/vinculo_instalacao(instalacao)/'credencial.dpapi'


def _sem_links(arquivo):
    # Inclusive junctions nos pais: não gravar/ler fora do perfil autorizado.
    for parte in (arquivo,*arquivo.parents):
        if parte.is_symlink() or getattr(parte,'is_junction',lambda:False)():
            raise ValueError('Pasta de credenciais inválida.')


def salvar_credencial(dados,arquivo=None,*,instalacao=None):
    dados=_validar_credencial(dados)
    protegido=proteger_windows(json.dumps(dados,separators=(',',':')).encode(),vinculo_instalacao(instalacao))
    arquivo=Path(arquivo) if arquivo is not None else arquivo_credencial(instalacao)
    _sem_links(arquivo)
    arquivo.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    temporario=None
    try:
        with tempfile.NamedTemporaryFile(dir=arquivo.parent,delete=False) as f:
            temporario=Path(f.name);os.chmod(temporario,0o600)
            f.write(protegido);f.flush();os.fsync(f.fileno())
        os.replace(temporario,arquivo)
    finally:
        if temporario and temporario.exists():temporario.unlink()


def carregar_credencial(arquivo=None,*,instalacao=None):
    ambiente=os.getenv('AERI_RTD_NOTIFICACAO_AMBIENTE','').strip().lower()
    efetivo=ambiente or 'homologacao'  # Preserva o padrão já vigente do worker.
    if efetivo in ('producao','homologacao') and os.getenv('AERI_RTD_TOKEN_HOMOLOGACAO' if efetivo=='homologacao' else 'AERI_RTD_TOKEN'):
        return False
    arquivo=Path(arquivo) if arquivo is not None else arquivo_credencial(instalacao)
    if not arquivo.exists():return False
    _sem_links(arquivo)
    with arquivo.open('rb') as f:bruto=f.read(64*1024+1)
    if len(bruto)>64*1024:raise ValueError('Credencial protegida inválida.')
    dados=_validar_credencial(json.loads(desproteger_windows(bruto,vinculo_instalacao(instalacao))))
    if ambiente and ambiente!=dados['ambiente']:
        raise ValueError('Ambiente local diverge da credencial provisionada.')
    nome='AERI_RTD_TOKEN_HOMOLOGACAO' if dados['ambiente']=='homologacao' else 'AERI_RTD_TOKEN'
    if os.getenv(nome):return False
    os.environ[nome]=dados['token']
    os.environ['AERI_RTD_NOTIFICACAO_AMBIENTE']=dados['ambiente']
    return True


def limpar_autorizacoes_cursor(cur):
    cur.execute('''UPDATE rtd_provisionamentos_aeri SET envelope=NULL,estado='EXPIRADO'
        WHERE estado IN ('AUTORIZADO','LIBERADO') AND
        (expira_em<=clock_timestamp() OR envelope_expira_em<=clock_timestamp())''')


def emitir_envelope_cursor(cur,ident,desafio,impressao):
    from psycopg.types.json import Jsonb
    from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd
    from backend.app.servicos.rtd_cliente import ClienteRTD
    limpar_autorizacoes_cursor(cur)
    cur.execute('''SELECT * FROM rtd_provisionamentos_aeri WHERE id=%s
        AND estado='AUTORIZADO' AND expira_em>clock_timestamp() FOR UPDATE''',(ident,))
    item=cur.fetchone()
    if (not item or not hmac.compare_digest(item['desafio_hash'],hashlib.sha256(desafio.encode()).hexdigest())
            or not hmac.compare_digest(item['impressao_publica'],impressao)
            or not hmac.compare_digest(hashlib.sha256(item['chave_publica'].encode()).hexdigest(),impressao)
            or item['ambiente']!=_ambiente_envio_rtd()):
        raise ValueError('Autorização indisponível.')
    cliente=ClienteRTD(ambiente=item['ambiente'])
    envelope=selar(item['chave_publica'],ident,item['ambiente'],cliente.token)
    cur.execute('''UPDATE rtd_provisionamentos_aeri SET estado='LIBERADO',envelope=%s,
        envelope_expira_em=LEAST(expira_em,clock_timestamp()+INTERVAL '5 minutes')
        WHERE id=%s AND estado='AUTORIZADO' AND expira_em>clock_timestamp() RETURNING id''',(Jsonb(envelope),ident))
    if not cur.fetchone():raise ValueError('Autorização indisponível.')
    return {'ok':True,'ambiente':item['ambiente']}


def consumir_envelope_cursor(cur,ident,desafio):
    cur.execute('''WITH pronto AS (
        SELECT id,envelope FROM rtd_provisionamentos_aeri WHERE id=%s AND desafio_hash=%s
        AND estado='LIBERADO' AND expira_em>clock_timestamp() AND envelope_expira_em>clock_timestamp()
        AND envelope IS NOT NULL FOR UPDATE)
        UPDATE rtd_provisionamentos_aeri p SET estado='CONSUMIDO',envelope=NULL,consumido_em=clock_timestamp()
        FROM pronto WHERE p.id=pronto.id AND p.estado='LIBERADO'
        RETURNING pronto.envelope,p.ambiente''',(ident,hashlib.sha256(desafio.encode()).hexdigest()))
    item=cur.fetchone()
    if not item:raise ValueError('Autorização indisponível.')
    return item['envelope'],item['ambiente']
