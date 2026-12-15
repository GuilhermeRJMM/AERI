const normal = t => String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/&/g,' e ').replace(/[^a-z0-9]+/g,' ').trim();

const HISTORICO = /\b(?:imovel|bem|matricula|propriedade)\s+(?:ja\s+|anteriormente\s+)?(?:oriund[oa]|proveniente|decorrente|adquirid[oa]|recebid[oa])\s+(?:de|da|do|em|por)\b/;
const FORMA = /^(?:(?:escritura(?: publica)?|(?:contrato|termo)(?: de instrumento particular| particular)?|instrumento(?: particular| publico)?|titulo(?: judicial| extrajudicial)?|mandado(?: judicial)?|carta|registro|averbacao|av|retificacao cadastral|requerimento|pedido|certidao|transmissao|sentenca)(?: (?:de|do|da|dos|das|para|referente a))?(?: |$))+$/;
const ATO_ADICIONAL = /(?:\be|\bcumulad[oa] com|\bconcomitante com|\bcom (?:o )?(?:registro|averbacao) (?:de|da|do))$/;
const ATO_COM = /\bcom(?: pacto adjeto de| constituicao de| garantia de| garantia por)?$/;

function tem(trecho, termos=[], regra=null) {
    const texto = ` ${trecho} `;
    return termos.some(termo => {
        const palavra = normal(termo);
        if (!palavra) return false;
        const procura = ` ${palavra} `;
        for (let i=texto.indexOf(procura); i>=0; i=texto.indexOf(procura,i+1)) {
            const antes = texto.slice(0,i+1).trim();
            const depois = texto.slice(i+procura.length).trim();
            if (/\b(?:sem|nao inclui|nao contem)$/.test(antes)) continue;
            if (!regra) return true;
            if (/^(?:anterior|preexistente|ja registrad[oa])\b/.test(depois)) continue;
            if (!antes || FORMA.test(antes) || ATO_ADICIONAL.test(antes) || (regra.aceita_com && ATO_COM.test(antes))) return true;
        }
        return false;
    });
}

export function perfisDoTitulo(titulo,regras) {
    // Sinais de um ato não são emprestados a outro trecho independente do título.
    const trechos = String(titulo||'').split(/[;+|\n]/)
        .map(t => normal(t).split(HISTORICO,1)[0].trim()).filter(Boolean);
    return trechos.flatMap(trecho => {
        const encontrados = (regras?.perfis||[]).filter(p =>
            tem(trecho,p.termos,p) || (tem(trecho,p.termos_condicionais,p) && !tem(trecho,p.excluir_condicionais))
        );
        const atos = new Set(encontrados.map(p=>p.id));
        const sinais = Object.entries(regras?.sinais||{}).filter(([,termos])=>tem(trecho,termos)).map(([id])=>id);
        if (/^escritura(?: publica)?\b/.test(trecho)) sinais.push("forma:escritura");
        return encontrados.filter(p=>!(p.alternativo_a||[]).some(id=>atos.has(id)))
            .map(p=>({id:p.id,rotulo:p.rotulo,sinais:[...sinais,...[...atos].map(id=>`ato:${id}`)]}));
    });
}

export function pertinenteAoTitulo(item,perfis) {
    return (item.regras_sugestao||[]).some(({atos=[],todos=[],algum=[]}) =>
        (!atos.length && !todos.length && !algum.length) || perfis.some(p =>
            (!atos.length || atos.includes(p.id)) && todos.every(s=>p.sinais.includes(s))
            && (!algum.length || algum.some(s=>p.sinais.includes(s)))
        )
    );
}

export function numeroDigitado(valor) {
    if (/^[0-9]{0,12}$/.test(valor)) return valor;
    if (/^[0-9]{1,3}(?:\.[0-9]{3})+$/.test(valor) && valor.replace(/\./g,'').length<=12)
        return valor.replace(/\./g,'');
    return null;
}

export function listaMatriculas(valor) {
    if (Array.isArray(valor)) return valor.length ? [...valor] : [''];
    if (!valor) return [''];
    return String(valor).split(/\s+e\s+|\s*[,;]\s*/).map(v=>numeroDigitado(v.trim())??'');
}
