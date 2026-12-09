import type { MediaType } from '$lib/stores/editor.svelte';

/** Medida (ancho × alto, en píxeles) y duración (s, solo videos) de un archivo de escena */
export type MediaInfo = { w: number; h: number; s?: number } | 'error';

/** Medidas ya leídas: cada archivo se lee una sola vez */
const known = new WeakMap<File, MediaInfo>();

/** La medida ya leída de un archivo, o null si todavía no se leyó */
export function knownMediaInfo(file: File): MediaInfo | null
{
    return known.get(file) ?? null;
}

/**
 * Lee la medida de un video (solo sus datos, sin cargarlo entero) o de una
 * imagen. Si el archivo no se puede leer, da 'error'.
 */
export function readMediaInfo(file: File, type: MediaType): Promise<MediaInfo>
{
    const k = known.get(file);
    if (k) return Promise.resolve(k);
    return new Promise(resolve => {
        const url = URL.createObjectURL(file);
        const done = (m: MediaInfo) => { URL.revokeObjectURL(url); known.set(file, m); resolve(m); };
        if (type === 'video')
        {
            const v = document.createElement('video');
            v.preload = 'metadata';
            v.muted = true;
            v.onloadedmetadata = () => done(v.videoWidth && v.videoHeight ? { w: v.videoWidth, h: v.videoHeight, s: v.duration } : 'error');
            v.onerror = () => done('error');
            v.src = url;
        }
        else
        {
            const img = new Image();
            img.onload = () => done({ w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = () => done('error');
            img.src = url;
        }
    });
}
