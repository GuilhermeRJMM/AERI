-- Somente metadados e payload cifrado; o PDF permanece na serventia.
CREATE TABLE IF NOT EXISTS rtd_preparacoes_locais_aeri (
    id UUID PRIMARY KEY,
    intimacao_id UUID NOT NULL REFERENCES intimacoes_aeri(id),
    usuario VARCHAR(80) NOT NULL REFERENCES usuarios_aeri(usuario),
    sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    tamanho INTEGER NOT NULL CHECK (tamanho BETWEEN 1 AND 26214400),
    estado VARCHAR(16) NOT NULL DEFAULT 'AGUARDANDO'
        CHECK (estado IN ('AGUARDANDO','LENDO','PRONTO','FALHA','EXPIRADO')),
    dados_cifrados TEXT,
    erro VARCHAR(240),
    lease UUID,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    alterado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expira_em TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours'
);
CREATE INDEX IF NOT EXISTS idx_rtd_local_pendente ON rtd_preparacoes_locais_aeri(estado,criado_em);
ALTER TABLE rtd_notificacao_envios_aeri DROP CONSTRAINT IF EXISTS rtd_notificacao_envios_aeri_estado_check;
ALTER TABLE rtd_notificacao_envios_aeri ADD CONSTRAINT rtd_notificacao_envios_aeri_estado_check CHECK (estado IN (
    'AGUARDANDO_EXECUTOR','ENVIANDO','CRIADO','CRIADO_REVISAR','HOMOLOGACAO_OK','INCERTO',
    'FALHA_ARQUIVO','FALHA_VALIDACAO','RECUSADO'));
CREATE TABLE IF NOT EXISTS rtd_envios_locais_aeri (
    envio_id UUID PRIMARY KEY REFERENCES rtd_notificacao_envios_aeri(id),
    preparacao_id UUID NOT NULL REFERENCES rtd_preparacoes_locais_aeri(id),
    impressao CHAR(64) NOT NULL UNIQUE,
    pedido_cifrado TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
