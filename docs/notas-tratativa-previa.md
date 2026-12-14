# Tratativa prévia no Gerador de Notas

Origem: alterações de 14/12/2026 no [Criador de Notas](https://github.com/dudufamilia2005-cmd/Criador-de-Notas/compare/c4c85dc...124049c).

- O escrevente vê a indicação de contato prévio na pendência e continua podendo montar e visualizar a nota. Para emitir uma nota com essa indicação, preenche o protocolo e solicita a liberação.
- Supervisores, substitutos e administradores com acesso ao gerador podem mudar a regra e decidir solicitações na aba **Tratativa prévia**. No início, **Requerimento não apresentado** é a única pendência sujeita à regra.
- O servidor vincula a liberação ao usuário, ao protocolo, ao conteúdo do rascunho e às pendências restritas. A aprovação dura 20 minutos. O banco guarda a impressão do rascunho, não o texto nem o documento gerado.
- Não há senha compartilhada, configuração por navegador ou edição de catálogo jurídico em produção. As configurações e decisões têm auditoria. A liberação operacional não equivale a revisão jurídica.
- A pendência **Requerimento com dado incorreto** tem resumo próprio e mantém a indicação de revisão jurídica pendente. As fundamentações existentes não foram substituídas.
- A comparação também encontrou quatro modelos anteriores, de setembro, sobre cédulas e desmembramento. Eles não entram nesta atualização: requerem revisão específica da aplicabilidade e das referências antes da incorporação.

A migração `071_notas_tratativa.sql` cria as tabelas quando o AERI inicializar a versão publicada. A integração não exige uma nova variável de ambiente.
