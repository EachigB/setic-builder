<script lang="ts">
    import { editor } from '$lib/stores/editor.svelte';
    import { Film, Image, Plus, X } from '@lucide/svelte';

    let { onAddScene, onSwitchScene, onRemoveScene }: {
        onAddScene: (file: File) => void;
        onSwitchScene: (id: string) => void;
        onRemoveScene: (id: string) => void;
    } = $props();

    let fileInputEl: HTMLInputElement;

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
</script>

<div class="flex items-center gap-1 px-2 h-9 bg-surface-950 border-b border-surface-700 overflow-x-auto shrink-0">
    {#each editor.scenes as scene, i (scene.id)}
        {@const isActive = editor.activeSceneId === scene.id}
        <div
            role="button"
            tabindex="0"
            draggable="true"
            data-scene-tab={scene.id}
            class="scene-tab flex items-center gap-1.5 px-3 h-full text-xs whitespace-nowrap transition-colors border-b-2 shrink-0 cursor-pointer select-none
                   {isActive
                       ? 'border-primary-500 text-white bg-surface-800'
                       : 'border-transparent text-surface-400 hover:text-surface-200 hover:bg-surface-800/50'}"
            class:dragging={dragId === scene.id}
            class:drop-before={dropAt?.index === i && !dropAt.after}
            class:drop-after={dropAt?.index === i && dropAt.after}
            title={i === 0
                ? 'Escena 1: el escenario empieza aquí. Arrastra las pestañas para cambiar el orden.'
                : `Escena ${i + 1}. Arrastra las pestañas para cambiar el orden.`}
            onclick={() => onSwitchScene(scene.id)}
            onkeydown={(e) => handleKeydown(e, scene.id)}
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
</div>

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
</style>
