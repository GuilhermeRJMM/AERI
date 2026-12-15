export function perfisDoTitulo(titulo,regras) {
    const normal = t => String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
        .replace(/&/g,' e ').replace(/[^a-z0-9]+/g,' ').trim();
    // Histórico do imóvel não é um novo ato. Preserva atos separados de propósito no título.
    const historico = /\b(?:imovel|bem|matricula|propriedade)\s+(?:ja\s+|anteriormente\s+)?(?:oriund[oa]|proveniente|decorrente|adquirid[oa]|recebid[oa])\s+(?:de|da|do|em|por)\b/;
    const trechos = String(titulo||'').split(/[;+\n]/).map(t => normal(t).split(historico,1)[0].trim()).filter(Boolean);
    const tem = (trecho,termos=[]) => termos.some(termo => {
        const palavra = normal(termo);
        if (!palavra) return false;
        const texto = ` ${trecho} `, procura = ` ${palavra} `;
        for (let i=texto.indexOf(procura); i>=0; i=texto.indexOf(procura,i+1)) {
            if (!/\b(?:sem|nao inclui|nao contem) $/.test(texto.slice(0,i+1))) return true;
        }
        return false;
    });
    const encontrados = (regras?.perfis||[]).filter(p => trechos.some(t =>
        tem(t,p.termos) || (tem(t,p.termos_condicionais) && !tem(t,p.excluir_condicionais))
    ));
    const ids = new Set(encontrados.map(p=>p.id));
    return encontrados.filter(p => !(p.alternativo_a||[]).some(id=>ids.has(id)));
}

export function pertinenteAoTitulo(item,perfis) {
    return !perfis.length || (item.contextos||[]).includes('*')
        || perfis.some(p=>(item.contextos||[]).includes(p.id));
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
