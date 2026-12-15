# Sugestões de pendências por ato

O filtro do Gerador de Notas organiza a lista de trabalho. Não decide se uma exigência é cabível, não muda a redação jurídica e não seleciona pendências por conta própria.

- Cada modelo de emissão tem regras pelo seu ID, não pela categoria em que aparece no catálogo. Regras podem exigir um ato específico, um sinal no título ou ambos.
- “Instrumento particular”, “contrato”, “escritura pública” e “mandado” sem indicação de ato só exibem conferências gerais. O título literal da Tri7 não é substituído.
- GEO, SIG-RI e divergências de memorial certificado ficam restritos aos procedimentos técnicos pertinentes. A simples menção a um imóvel georreferenciado não torna a venda um pedido de georreferenciamento.
- Imóvel rural ou urbano não é presumido. A palavra “rural” no nome de uma cédula não identifica o imóvel. A indicação rural de um trecho independente não é usada para o ato urbano de outro trecho.
- Os grupos tributários, cédulas, garantias, cancelamentos, obras, cadastro, desmembramento e demais atos são tratados separadamente. O filtro reconhece atos explícitos combinados, como “Venda e compra; Doação”.
- Se o título for genérico, incompleto ou não reconhecido, o catálogo completo continua disponível em **Ver todas as pendências**. O sistema não inclui uma pendência recém-cadastrada nas sugestões sem uma regra definida.
- Itens já escolhidos são preservados em **Selecionadas**. Quando ficam fora das novas sugestões, a tela alerta o escrevente para conferir o rascunho antes de emitir.

Ao incluir um modelo novo, cadastre sua regra em `backend/app/gerador_notas/contextos.py` e acrescente cenário positivo e incompatibilidades em `tests/test_nota_regras.mjs`. O teste da matriz verifica os 77 modelos atuais; exemplos de títulos não substituem a conferência do documento.
