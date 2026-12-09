/**
 * Escalar los contornos de una escena cuando su video (o imagen) cambia de medida.
 *
 * Cada contorno se guarda como `<path d="…"/>` en píxeles del archivo sobre el
 * que se dibujó. Si el archivo se cambia por otro de otra medida (por ejemplo,
 * el optimizado de 1280 × 720 en lugar del original de 1920 × 1080), cada punto
 * se multiplica por sx (a lo ancho) y sy (a lo alto) para que el contorno siga
 * sobre lo mismo. Entiende todos los comandos de SVG, absolutos y relativos,
 * aunque el Builder (Paper.js) solo usa M, l, h, v, c y z.
 */

/** Qué es cada número de cada comando: x, y, k (se deja igual) o f (bandera 0/1) */
const ARGS: Record<string, string> = {
    m: 'xy', l: 'xy', t: 'xy', h: 'x', v: 'y',
    c: 'xyxyxy', s: 'xyxy', q: 'xyxy',
    a: 'xykffxy', // radios, giro, banderas, punto final
};

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

/** Escala los datos de un contorno (lo que va en d="…"). Si no se entienden, lanza un error. */
export function scalePathData(d: string, sx: number, sy: number): string
{
    let out = '';
    let i = 0;
    let cmd = '';
    const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++; };
    const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

    for (;;)
    {
        skip();
        if (i >= d.length) break;
        const ch = d[i];
        if (/[a-zA-Z]/.test(ch))
        {
            cmd = ch;
            i++;
            out += ch;
            if (ch === 'z' || ch === 'Z') continue;
            if (!ARGS[ch.toLowerCase()]) throw new Error(`comando desconocido: ${ch}`);
        }
        else if (!cmd || cmd === 'z' || cmd === 'Z')
        {
            throw new Error(`número sin comando en la posición ${i}`);
        }
        else
        {
            out += ' '; // otro grupo del mismo comando
        }

        const vals: string[] = [];
        for (const kind of ARGS[cmd.toLowerCase()])
        {
            skip();
            if (kind === 'f')
            {
                const f = d[i];
                if (f !== '0' && f !== '1') throw new Error(`bandera no válida en la posición ${i}`);
                vals.push(f);
                i++;
                continue;
            }
            const m = NUMBER.exec(d.slice(i));
            if (!m) throw new Error(`falta un número en la posición ${i}`);
            i += m[0].length;
            const v = parseFloat(m[0]);
            vals.push(kind === 'x' ? fmt(v * sx) : kind === 'y' ? fmt(v * sy) : m[0]);
        }
        out += vals.join(',');
    }
    return out;
}

/**
 * Escala un contorno guardado (`<path d="…"/>`). Si no se puede entender, lo
 * devuelve igual y `ok` queda en false.
 */
export function scaleSvgPath(svg: string, sx: number, sy: number): { path: string; ok: boolean }
{
    const m = svg.match(/d="([^"]*)"/);
    if (!m) return { path: svg, ok: false };
    try
    {
        return { path: svg.replace(m[0], `d="${scalePathData(m[1], sx, sy)}"`), ok: true };
    }
    catch
    {
        return { path: svg, ok: false };
    }
}
