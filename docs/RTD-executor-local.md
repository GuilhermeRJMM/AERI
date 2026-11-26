# RTD pelo executor local

O fluxo de preparação e envio de Documentos RTD.pdf não depende de Vercel Blob.

1. Salve o PDF definitivo como `Documentos RTD.pdf` na pasta de rede do IN.
2. Selecione esse mesmo arquivo no Analisador RGI. Pode selecionar uma cópia, desde que os bytes sejam idênticos.
3. O navegador envia apenas tamanho e SHA-256. O executor encontra o IN nas raízes autorizadas, verifica o PDF e faz uma cópia privada temporária no perfil Windows que executa a tarefa.
4. Confira devedor, endereço, credor, cartório e ambiente. A confirmação de cada destinatário cria uma intenção persistente de envio. O próximo destinatário não é enviado automaticamente.
5. Acompanhe o resultado no histórico do IN. `AGUARDANDO_EXECUTOR` significa confirmado na fila, não enviado. `ENVIANDO` significa execução iniciada. `INCERTO` exige consulta na Central; nunca é reenviado automaticamente.

## Instalação

- Aplicar a migração `069_rtd_executor_local.sql` pelo mecanismo normal da aplicação.
- Atualizar o executor pelo script `scripts/atualizar_executor.py`, que preserva `.env`, faz backup e verifica o código antes de reiniciar a tarefa.
- Manter o usuário Windows da tarefa com acesso de leitura às pastas dos INs e de escrita no próprio perfil. A cópia fica em `%LOCALAPPDATA%/AnalisadorRGI/rtd-privado`, herdando a proteção do perfil; não compartilhar essa pasta.
- Não são necessárias novas portas, serviços HTTP ou chaves Blob. O worker usa as credenciais RTD, conexão PostgreSQL e chave de cifra já configuradas. Servidor e executor devem compartilhar a mesma chave de cifra.
- O ambiente de envio continua definido por `AERI_RTD_NOTIFICACAO_AMBIENTE`; ausente, permanece homologação. Nenhum teste precisa notificar a Central real.

## Garantias e limites

- PDF de até 25 MiB, sem compressão, assinatura adicional ou regravação. A assinatura existente não é modificada.
- Apenas metadados, dados extraídos cifrados e pedido cifrado ficam no banco; nunca o PDF.
- Preparações expiram em 24 horas; os snapshots locais vencidos são removidos enquanto o executor estiver ativo. Se desligado, serão removidos no próximo ciclo com a rede acessível.
- Chave de operação e impressão da intenção são únicas no PostgreSQL. Dois cliques, abas ou workers não repetem a mesma intenção, mesmo usando outra chave.
- Antes de enviar, o executor verifica novamente usuário ativo/permissão, fase, validade, ambiente, tamanho e hash.
- A fila não promete entrega exatamente uma vez pela Central: sem idempotência externa, queda depois do POST pode deixar resultado incerto. A medida segura é **não repetir** e exigir conferência na Central.
- A rota antiga de envio Blob é bloqueada para impedir que uma aba antiga contorne a nova fila. Atualize a página após a publicação.
- Fechar o formulário não cancela um envio já confirmado. Se houver falha de rede, o registro continua no histórico e a mesma intenção não cria outro pedido.

## Verificação sem notificações reais

Testes unitários com Central simulada e testes PostgreSQL opt-in em schema efêmero exclusivo (`codex_rtd_teste_<uuid>`), removido ao terminar. Nunca executar testes com tabelas operacionais como fixtures.

`AERI_TEST_RTD_LOCAL_DB=1` habilita `tests/test_rtd_local_postgres.py`; a conexão precisa permitir criar/remover o schema exclusivo de teste.
