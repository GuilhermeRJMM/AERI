# Provisionamento seguro do RTD no executor

> **For agentic workers:** usar superpowers:executing-plans, TDD e revisão independente final.

**Goal:** reutilizar a chave RTD já existente no Vercel no executor desta máquina, sem revelá-la, sem depender de Blob e sem alterar as garantias de não repetição.

**Architecture:** operador local autorizado cria no PostgreSQL uma autorização efêmera com chave pública RSA-3072 e hash de desafio aleatório. Um POST de máquina, autenticado por HMAC com chave derivada do segredo de integração já compartilhado pelo servidor/executor, permite ao backend cifrar a chave RTD com AES-GCM e encapsular a chave AES para aquela RSA pública. Nenhum token é devolvido por HTTP. O executor consome atomicamente o envelope no banco, decifra somente em memória, valida uma consulta RTD sem efeito operacional e guarda o token via DPAPI CurrentUser; o worker carrega esse arquivo ao iniciar.

**Spec:** proposta de transferência cifrada, vinculada ao executor, com autenticação, uso único, prazo curto e auditoria, expressamente aprovada pelo usuário neste chat.

**Alternativas:** solicitar nova chave (desnecessário se o backend já consegue ler a atual); endpoint que revele segredo (rejeitado); colocar token na fila de cada envio com cifra compartilhada (aumenta exposição e não vincula à máquina; rejeitado). Escolha técnica: provisionamento pontual híbrido, sem chave privada persistida e sem portas locais.

## Restrições e revisão

- Não usar o token de hashes para ampliar silenciosamente seu escopo; HMAC separado por domínio e autorização de provisionamento explicitamente registrada pelo operador com acesso local ao banco.
- Autorização: 10 minutos; envelope: até 5 minutos e nunca além da autorização. Consumo único; resposta perdida não gera nova autorização nem despacho RTD.
- Sem Origin/cookie, sem CORS, somente POST JSON <= 4 KiB, Host exato, HTTPS no cliente, sem redirects, erros genéricos, auditoria sem corpos/segredos.
- RSA privada apenas em memória. DPAPI por usuário Windows, sem escopo LocalMachine. Não alterar `.env` nem persistir token em claro.
- Testar desafio errado, replay, prazo, HMAC/cifra adulterados, chave pública errada, corrida de consumo, isolamento de usuário Windows e não repetição de notificações.
- Não disparar notificações reais. Validação de instalação somente consulta de cartórios na Central.
- Preservar arquivos não rastreados do usuário e deploy atual até revisar/testar. Durante a implantação a fila nova pode aguardar configuração, mas não deve ser consumida sem chave.

## Task 1 — envelope, DPAPI e autorização

- [x] Testes RED para envelope vinculado a UUID/chave, adulteração, segredo ausente e DPAPI.
- [x] Implementar serviço, migração 070, rota interna limitada e testes de autorização/concorrência em schema efêmero.
- [x] Testes GREEN e regressões RTD.

## Task 2 — provisionamento, instalação e publicação

- [x] Testes RED para carregamento da credencial protegida sem substituir configuração explícita, falhas de transporte e consumo único.
- [x] Implementar CLI sem segredos em argumentos/logs e integrar carregamento DPAPI ao worker.
- [x] Revisão independente do conjunto; uma rodada RED→GREEN de correções importantes, se houver.
- [x] Verificar regressões PostgreSQL/Node, commit restrito, publicar, atualizar executor com backup, provisionar e validar somente leitura.
- [x] Conferir saúde/versão, configurações preservadas, presença do worker e ausência de novas notificações reais.

## Ledger

- Base: commit local `a6f428a` contém fluxo RTD local já testado; remoto main ainda `1c3fd34`. Checkout existente isolado em branch publicar-protocolo-notas.
- Pre-flight: serviço produz envelope/credencial DPAPI; rota e CLI compartilham formato v1, UUID, desafio, HMAC e AAD. Worker apenas importa credencial no startup, preservando a fila/idempotência já testadas.
- Ruling: a autorização será criada pela CLI do operador com acesso ao PostgreSQL e ao segredo de integração já instalado — evita endpoint aberto ou ampliar o token de hashes. Custo: exige executar o provisionador local uma vez no mesmo usuário Windows da tarefa.
- Task 1: complete — criptografia e DPAPI reais; backend protegido e consumo PostgreSQL concorrente testados. Não foram executados POSTs na Central.
- Revisão independente: `revisao_provisionamento_rtd`. Três achados importantes corrigidos em um passe RED→GREEN: MAC de resposta para rejeitar envelope novo forjado só com pública; DPAPI/cache vinculado à instalação e banco; preservar ambiente efetivo de homologação explicitamente configurado.
- Ruling: vínculo local inclui caminho canônico e host/porta/nome do banco, não sua senha — mudança de instalação/banco exige provisionar novamente; rotação da senha PostgreSQL não troca a identidade da serventia. Custo: mover a pasta ou trocar o endpoint do banco exige reprovisionamento.
- Teste novo de resposta perdida simula commit do envelope seguido de falha HTTP: a CLI consome a autorização existente com um único POST e somente consulta cartórios; nenhuma notificação.
- Verificação final pré-publicação: 193 testes aprovados, 9 subtestes, 1 skip (symlink sem permissão Windows); ambos os testes Node RTD aprovados; diff --check limpo.
- Correção adicional no isolamento do harness PostgreSQL: search_path passa a SET LOCAL, com lock_timeout/statement_timeout. A execução anterior foi interrompida, seu schema exclusivo removido e as duas conexões do pool restauradas ao padrão public. Nova bateria passou em 48,63 s; consulta externa paralela confirmou schema public e site saudável. Nenhuma fixture usa tabelas operacionais.
- Baseline operacional antes da implantação: 39 registros de tentativa de envio e 400 pedidos RTD. Nenhum POST à Central foi feito pela implementação ou pelos testes.
- Publicado: commit de código `5568eabc26696bf9f3668e9035e209af1b71f062`, Vercel success. Saúde 200, JS local novo 200, rota de provisionamento somente POST (GET 405).
- Instalação atualizada com `atualizar_executor.py`, 282 arquivos, motor preservado `2.2.1+0ceb31e9b9aa`, configurações preservadas e backup em `.tmp/atualizacoes/20261126T175528Z` da instalação.
- Provisionamento real concluído: mesmo token já configurado no Vercel; envelope consumido e apagado, credencial DPAPI CurrentUser instalada, GET de cartórios validado. Nenhuma rotação de chave nem escrita na Central.
- Tarefa reiniciada: log de carga DPAPI e presença RTD recente confirmados; outro processo do Python instalado também abriu a credencial. `.env` e `.env.buscas.local` mantêm alteração de 21/10/2026, sem gravação nesta tarefa.
- Pós-validação: 39 envios e 400 pedidos (iguais ao baseline), zero schemas de testes restantes, conexão default em public, site saudável. Não foi realizado envio real para validar a operação final de notificação; foi validado com Central simulada e consulta real de leitura.
- Task 2: complete. Sem achados menores adiados pelo revisor.
