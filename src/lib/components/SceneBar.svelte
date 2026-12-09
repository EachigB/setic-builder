<script lang="ts">
    import { editor, type SceneData } from '$lib/stores/editor.svelte';
    import { knownMediaInfo, readMediaInfo, type MediaInfo } from '$lib/mediaInfo';
    import { ArrowLeftRight, Film, Image, Plus, X } from '@lucide/svelte';

    let { onAddScene, onSwitchScene, onRemoveScene, onReplaceScene }: {
        onAddScene: (file: File) => void;
        onSwitchScene: (id: string) => void;
        onRemoveScene: (id: string) => void;
        /** Cambiar el video (o la imagen) de una escena, conservando sus blancos */
        onReplaceScene: (id: string, file: File) => void;
    } = $props();

    let fileInputEl: HTMLInputElement;

    // ── Cambiar el video de una escena (botón ⇄ de la pestaña activa) ───────
    let replaceInputEl: HTMLInputElement;
    let replaceId: string | null = null;

    function askReplace(id: string): void
    {
        hideCard();
        replaceId = id;
        // Que el selector de archivos ya pida video o imagen, según la escena
        const scene = editor.scenes.find(s => s.id === id);
        replaceInputEl.accept = scene?.mediaType === 'image' ? 'image/*' : 'video/*';
        replaceInputEl.click();
    }

    function handleReplaceChange(e: Event): void
    {
        const input = e.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        if (file && replaceId) onReplaceScene(replaceId, file);
        input.value = '';
        replaceId = null;
    }

    function handleFileChange(e: Event): void
    {
        const file = (e.currentTarget as HTMLInputElement).files?.[0];
        if (file)
        {
            onAddScene(file);
            (e.currentTarget as HTMLInputElement).value = '';
        }
    }

    // ── Ordenar las escenas arrastrando su pestaña ───────────────────────────
    //
    // El escenario empieza por la primera escena (así lo juegan la vista previa
    // y SETIC Virt). Las pestañas son <div> y no <button>: Firefox no deja
    // arrastrar botones.

    /** Tipo propio para lo que se arrastra: así no cae como texto en un campo. */
    const DRAG_TYPE = 'application/x-setic-escena';

    /** La escena que se está arrastrando */
    let dragId = $state<string | null>(null);
    /** Dónde caería: antes de la pestaña `index`, o después si `after` */
    let dropAt = $state<{ index: number; after: boolean } | null>(null);

    function handleDragStart(e: DragEvent, id: string): void
    {
        hideCard();
        dragId = id;
        if (e.dataTransfer)
        {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData(DRAG_TYPE, id); // Firefox no arrastra sin datos
        }
    }

    function handleDragOver(e: DragEvent, index: number): void
    {
        if (!dragId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        // Soltarla junto a sí misma no la mueve: no se marca nada
        const from = editor.scenes.findIndex(s => s.id === dragId);
        const to = index + (after ? 1 : 0);
        dropAt = to === from || to === from + 1 ? null : { index, after };
    }

    function handleDrop(e: DragEvent): void
    {
        e.preventDefault();
        if (dragId && dropAt) editor.moveScene(dragId, dropAt.index + (dropAt.after ? 1 : 0));
        endDrag();
    }

    function endDrag(): void
    {
        dragId = null;
        dropAt = null;
    }

    function handleKeydown(e: KeyboardEvent, id: string): void
    {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onSwitchScene(id);
    }

    // ── Ficha de la pestaña ──────────────────────────────────────────────────
    //
    // Al pasar el cursor por una pestaña se ve el nombre completo de la escena,
    // cuánto pesa su archivo (el que está en el servidor, si se abrió un
    // escenario publicado) y su medida y duración. Las zonas se dibujan sobre la
    // medida del archivo: si se cambia por otro de otra medida, quedan corridas.

    /** La ficha que se ve: de qué escena y dónde (debajo de su pestaña) */
    let card = $state<{ id: string; x: number; y: number } | null>(null);
    /** Medida del archivo de la escena de la ficha (null mientras se lee) */
    let cardMedida = $state<MediaInfo | null>(null);
    let cardTimer: ReturnType<typeof setTimeout> | undefined;
    const CARD_W = 320;

    function showCard(el: HTMLElement, scene: SceneData, wait = 150): void
    {
        if (dragId) return;
        clearTimeout(cardTimer);
        cardTimer = setTimeout(() => {
            const r = el.getBoundingClientRect();
            card = {
                id: scene.id,
                x: Math.max(8, Math.min(r.left, window.innerWidth - CARD_W - 8)),
                y: r.bottom + 6,
            };
            const file = scene.file;
            cardMedida = file ? knownMediaInfo(file) : null;
            if (file && !cardMedida)
                readMediaInfo(file, scene.mediaType).then(m => { if (card?.id === scene.id) cardMedida = m; });
        }, wait);
    }

    function hideCard(): void
    {
        clearTimeout(cardTimer);
        card = null;
    }

    const num1 = (n: number) => n.toLocaleString('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    /** Peso en MB, con la misma cuenta que el explorador de archivos (1 MB = 1024 × 1024 bytes) */
    function peso(bytes: number): string
    {
        return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${num1(bytes / (1024 * 1024))} MB`;
    }
</script>

<div
    class="flex items-center gap-1 px-2 h-9 bg-surface-950 border-b border-surface-700 overflow-x-auto shrink-0"
    onscroll={hideCard}
>
    {#each editor.scenes as scene, i (scene.id)}
        {@const isActive = editor.activeSceneId === scene.id}
        <div
            role="button"
            tabindex="0"
            draggable="true"
            data-scene-tab={scene.id}
            aria-label={`Escena ${i + 1}: ${scene.mediaName}`}
            class="scene-tab flex items-center gap-1.5 px-3 h-full text-xs whitespace-nowrap transition-colors border-b-2 shrink-0 cursor-pointer select-none
                   {isActive
                       ? 'border-primary-500 text-white bg-surface-800'
                       : 'border-transparent text-surface-400 hover:text-surface-200 hover:bg-surface-800/50'}"
            class:dragging={dragId === scene.id}
            class:drop-before={dropAt?.index === i && !dropAt.after}
            class:drop-after={dropAt?.index === i && dropAt.after}
            onclick={() => onSwitchScene(scene.id)}
            onkeydown={(e) => handleKeydown(e, scene.id)}
            onmouseenter={(e) => showCard(e.currentTarget, scene)}
            onmouseleave={hideCard}
            onfocus={(e) => showCard(e.currentTarget, scene, 0)}
            onblur={hideCard}
            ondragstart={(e) => handleDragStart(e, scene.id)}
            ondragover={(e) => handleDragOver(e, i)}
            ondrop={handleDrop}
            ondragend={endDrag}
        >
            <span class="scene-num" class:scene-num--first={i === 0}>{i + 1}</span>
            {#if scene.mediaType === 'video'}
                <Film size={11} />
            {:else}
                <Image size={11} />
            {/if}
            <span class="max-w-32 truncate">{scene.mediaName}</span>
            {#if isActive}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <span
                    class="scene-replace ml-0.5 text-surface-400 hover:text-white transition-colors p-0.5 rounded"
                    aria-label="Cambiar el video de esta escena (conserva sus blancos)"
                    onclick={(e) => { e.stopPropagation(); askReplace(scene.id); }}
                >
                    <ArrowLeftRight size={11} />
                </span>
            {/if}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <span
                class="ml-0.5 text-surface-600 hover:text-red-400 transition-colors p-0.5 rounded"
                title="Quitar esta escena"
                onclick={(e) => { e.stopPropagation(); onRemoveScene(scene.id); }}
            >
                <X size={10} />
            </span>
        </div>
    {/each}

    <button
        class="flex items-center gap-1 px-2 h-full text-xs text-surface-500 hover:text-surface-200
               hover:bg-surface-800/50 transition-colors shrink-0 ml-1"
        onclick={() => fileInputEl.click()}
        title="Agregar escena"
    >
        <Plus size={12} />
        <span>Escena</span>
    </button>

    <input
        bind:this={fileInputEl}
        type="file"
        accept="image/*,video/*"
        class="hidden"
        onchange={handleFileChange}
    />
    <input
        bind:this={replaceInputEl}
        type="file"
        accept="video/*"
        class="hidden"
        data-replace-input
        onchange={handleReplaceChange}
    />
</div>

<!-- Ficha de la pestaña: nombre completo, peso, medida y duración -->
{#if card}
    {@const index = editor.scenes.findIndex(s => s.id === card?.id)}
    {@const scene = editor.scenes[index]}
    {#if scene}
        <div class="scene-card" role="tooltip" style:left="{card.x}px" style:top="{card.y}px" style:max-width="{CARD_W}px">
            <div class="scene-card__name">{scene.mediaName}</div>
            <div class="scene-card__data">
                <span>{scene.mediaType === 'video' ? 'Video' : 'Imagen'}</span>
                {#if scene.file}
                    <span class="scene-card__weight">{peso(scene.file.size)}</span>
                    {#if cardMedida === null}
                        <span class="scene-card__muted">leyendo…</span>
                    {:else if cardMedida !== 'error'}
                        <span>{cardMedida.w} × {cardMedida.h}</span>
                        {#if cardMedida.s && Number.isFinite(cardMedida.s)}<span>{num1(cardMedida.s)} s</span>{/if}
                    {/if}
                {:else}
                    <span class="scene-card__missing">falta el archivo</span>
                {/if}
            </div>
            <div class="scene-card__order">
                {index === 0 ? 'Escena 1: el escenario empieza aquí' : `Escena ${index + 1}`}
            </div>
            <div class="scene-card__muted">Arrastra la pestaña para cambiar el orden</div>
            {#if editor.activeSceneId === scene.id}
                <div class="scene-card__muted">⇄ cambia el {scene.mediaType === 'video' ? 'video' : 'archivo'} de esta escena y conserva sus blancos</div>
            {/if}
        </div>
    {/if}
{/if}

<style>
    /* La pestaña que se arrastra queda tenue; una raya marca dónde va a caer */
    .scene-tab.dragging { opacity: 0.4; }
    .scene-tab.drop-before { box-shadow: inset 3px 0 0 0 var(--color-primary-400, #fb7185); }
    .scene-tab.drop-after { box-shadow: inset -3px 0 0 0 var(--color-primary-400, #fb7185); }

    /* Número de la escena; la 1 (donde empieza el escenario) en verde */
    .scene-num {
        min-width: 1rem;
        padding: 0 0.25rem;
        border-radius: 0.25rem;
        font-size: 0.65rem;
        font-weight: 700;
        line-height: 1rem;
        text-align: center;
        color: rgb(148 163 184);
        background: rgb(255 255 255 / 0.06);
    }
    .scene-num--first {
        color: #052e16;
        background: #4ade80;
    }

    /* Ficha de la pestaña (fija en la pantalla: la barra se desliza y la cortaría) */
    .scene-card {
        position: fixed;
        z-index: 60;
        pointer-events: none;
        padding: 0.55rem 0.7rem;
        border-radius: 0.5rem;
        border: 1px solid rgb(255 255 255 / 0.12);
        background: rgb(15 15 20 / 0.97);
        box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
        font-size: 0.72rem;
        line-height: 1.35;
        color: rgb(203 213 225);
    }
    .scene-card__name {
        color: #fff;
        font-weight: 600;
        font-size: 0.8rem;
        overflow-wrap: anywhere;
    }
    .scene-card__data {
        display: flex;
        flex-wrap: wrap;
        gap: 0.2rem 0.55rem;
        margin-top: 0.3rem;
    }
    .scene-card__weight { color: #fff; font-weight: 700; }
    .scene-card__missing { color: #f87171; font-weight: 600; }
    .scene-card__order { margin-top: 0.3rem; }
    .scene-card__muted { color: rgb(148 163 184); }
</style>
