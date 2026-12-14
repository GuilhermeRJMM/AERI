-- A configuração e as liberações são operacionais, não fazem parte da base jurídica.
CREATE TABLE IF NOT EXISTS notas_tratativa_aeri (
    exigencia VARCHAR(100) PRIMARY KEY,
    exige_contato BOOLEAN NOT NULL
);

CREATE TABLE IF NOT EXISTS notas_liberacoes_aeri (
    id UUID PRIMARY KEY,
    usuario TEXT NOT NULL,
    assinatura CHAR(64) NOT NULL,
    protocolo VARCHAR(12) NOT NULL,
    pendencias JSONB NOT NULL,
    estado VARCHAR(10) NOT NULL CHECK (estado IN ('PENDENTE', 'APROVADA', 'RECUSADA')),
    solicitado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expira_em TIMESTAMPTZ NOT NULL,
    supervisor TEXT,
    UNIQUE (usuario, assinatura)
);
CREATE INDEX IF NOT EXISTS idx_notas_liberacoes_fila ON notas_liberacoes_aeri (estado, expira_em, solicitado_em);
