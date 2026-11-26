"""Rota máquina-a-máquina: nunca devolve segredo, nem mesmo cifrado."""
import json
import os
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.app.database import conectar, preparar_banco
from backend.app.seguranca_web import registrar_auditoria_cursor
from backend.app.servicos.rtd_provisionamento import conferir_assinatura, emitir_envelope_cursor

ORIGEM_PADRAO='https://aeri-two.vercel.app'
router=APIRouter(prefix='/api/integracoes/executor/rtd',tags=['Executor RTD'],dependencies=[Depends(preparar_banco)])


class Solicitacao(BaseModel):
    model_config=ConfigDict(extra='forbid')
    id: UUID
    desafio: str=Field(pattern=r'^[a-f0-9]{64}$')
    impressao_publica: str=Field(pattern=r'^[a-f0-9]{64}$')


def emitir(dados,request):
    try:
        with conectar() as con,con.cursor() as cur:
            resultado=emitir_envelope_cursor(cur,dados.id,dados.desafio,dados.impressao_publica)
            registrar_auditoria_cursor(cur,request,'rtd_provisionamento_liberado','sucesso',
                recurso=str(dados.id),detalhes={'ambiente':resultado['ambiente'],'impressao_publica':dados.impressao_publica})
            con.commit()
        return resultado
    except ValueError:
        raise HTTPException(409,'Provisionamento indisponível ou já utilizado.') from None
    except Exception:
        # Sem mensagem original, corpo, cabeçalho Authorization ou erro de cifra.
        raise HTTPException(503,'Provisionamento indisponível. Confira a configuração do serviço.') from None


@router.post('/provisionamento')
async def provisionar(request: Request):
    origem=urlsplit(os.getenv('AERI_RTD_PROVISIONAMENTO_ORIGEM',ORIGEM_PADRAO))
    if ('origin' in request.headers or 'cookie' in request.headers or request.query_params
            or origem.scheme!='https' or origem.username or origem.password or origem.query or origem.fragment
            or origem.path not in ('','/') or not origem.netloc
            or request.headers.get('host','').lower()!=origem.netloc.lower()):
        raise HTTPException(403,'Endpoint exclusivo do executor autorizado.')
    if request.headers.get('content-type','').split(';')[0].strip().lower()!='application/json':
        raise HTTPException(415,'Envie application/json.')
    corpo=bytearray()
    async for parte in request.stream():
        corpo.extend(parte)
        if len(corpo)>4096:raise HTTPException(413,'Requisição acima do limite.')
    try:
        valido=conferir_assinatura(bytes(corpo),request.headers.get('authorization',''))
    except ValueError:
        raise HTTPException(503,'Provisionamento indisponível.') from None
    if not valido:raise HTTPException(401,'Autorização inválida.')
    try:
        dados=Solicitacao.model_validate(json.loads(corpo))
    except (ValueError,ValidationError):
        raise HTTPException(422,'Solicitação inválida.') from None
    resultado=await run_in_threadpool(emitir,dados,request)
    return JSONResponse(resultado,headers={'Cache-Control':'no-store','Pragma':'no-cache'})
