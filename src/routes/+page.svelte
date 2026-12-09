<script lang="ts">
    import Canvas from '$lib/components/Canvas.svelte';
    import EntitySidebar from '$lib/components/EntitySidebar.svelte';
    import VideoTimeline from '$lib/components/VideoTimeline.svelte';
    import CommandBar from '$lib/components/CommandBar.svelte';
    import SceneBar from '$lib/components/SceneBar.svelte';
    import { editor, ENTITY_COLORS, segundos } from '$lib/stores/editor.svelte';
    import { HitAction } from '$lib/values';
    import { generateId } from '$lib/utils';
    import { interpolatePaths, wrapPathData } from '$lib/interpolation';
    import BuilderHome from '$lib/components/BuilderHome.svelte';
    import UserBadge from '$lib/components/UserBadge.svelte';
    import { ArrowLeft } from '@lucide/svelte';
    import ScenarioPreview from '$lib/components/ScenarioPreview.svelte';
    import type { HitScenario, HitFile, Entity, EntityPath } from '$lib/models';
    import { clearWorkspace, type WorkspaceData } from '$lib/stores/persistence';
    import type { MediaType, SceneData } from '$lib/stores/editor.svelte';
    import { readMediaInfo } from '$lib/mediaInfo';
    import { scaleSvgPath } from '$lib/scalePath';
    import { saveScenario, uploadMedia } from '$lib/services/apiService';
    import { session, login, canUseBuilder } from '$lib/services/authService';
    import {
        COVER_NAME, downloadMedia, getScenario, uniqueName, updateScenario, type ScenarioSummary,
    } from '$lib/services/scenarioEditService';
    import { get } from 'svelte/store';

    let canvasRef: Canvas;
    let jsonInputEl: HTMLInputElement;

    // ── Restore dialog state ─────────────────────────────────────────────────

    let restoreDialog = $state<{
        show: boolean;
        savedData: WorkspaceData | null;
        currentMediaName: string;
    }>({ show: false, savedData: null, currentMediaName: '' });

    function tryRestore(): void
    {
        const saved = editor.loadSavedWorkspace();
        if (!saved || saved.entities.length === 0) return;

        if (saved.mediaName === editor.mediaName)
            applyRestore(saved);
        else
            restoreDialog = { show: true, savedData: saved, currentMediaName: saved.mediaName };
    }

    function applyRestore(data: WorkspaceData): void
    {
        editor.restoreWorkspace(data);
        for (const entity of data.entities)
        {
            const color = data.entityColors[entity.id] || '#ef4444';
            for (const ep of entity.paths)
                if (ep.path) canvasRef.addVisualPath(ep, color);
        }
    }

    function handleRestoreAccept(): void
    {
        if (restoreDialog.savedData)
            applyRestore(restoreDialog.savedData);
        restoreDialog = { show: false, savedData: null, currentMediaName: '' };
    }

    function handleRestoreDecline(): void
    {
        clearWorkspace();
        restoreDialog = { show: false, savedData: null, currentMediaName: '' };
    }

    // ── Scene management ──────────────────────────────────────────────────────

    /**
     * Load a file into the canvas. The `forSceneId` guard ensures that if the user
     * switches scenes before the async load completes, the stale `onReady` callback
     * is discarded — preventing paths from a previous load from painting on top of
     * the newly active scene.
     */
    function loadSceneIntoCanvas(file: File, forSceneId: string, onReady?: () => void): void
    {
        const guardedOnReady = onReady
            ? () => { if (editor.activeSceneId === forSceneId) onReady(); }
            : undefined;

        if (file.type.startsWith('video/'))
            canvasRef.loadVideo(file, guardedOnReady);
        else
            canvasRef.loadImage(file, guardedOnReady);
    }

    function restoreSceneVisuals(scene: SceneData): void
    {
        editor.entities = scene.entities;
        editor.entityColors = scene.entityColors;
        editor.colorIndex = scene.colorIndex;
        for (const entity of scene.entities)
        {
            const color = scene.entityColors[entity.id] || '#ef4444';
            for (const ep of entity.paths)
                if (ep.path) canvasRef.addVisualPath(ep, color);
        }
        // Restore video position to where the user left off
        if (scene.mediaType === 'video' && scene.currentTimeMs > 0)
            canvasRef.seekTo(scene.currentTimeMs);
    }

    /** Called when user adds the very first file or a new scene via SceneBar */
    function handleAddScene(file: File): void
    {
        // Flush and clear current scene if one exists
        if (editor.scenes.length > 0)
        {
            editor.flushToActiveScene();
            canvasRef.clearAllVisuals();
        }

        const isFirst = editor.scenes.length === 0;
        const scene = editor.addScene(file);

        // For new (empty) scenes we don't need to restore anything.
        // For the first scene, try to restore a previously saved workspace.
        const onReady = isFirst ? () => tryRestore() : undefined;
        loadSceneIntoCanvas(file, scene.id, onReady);
    }

    /** Switch the canvas to an already-loaded scene */
    function handleSwitchScene(id: string): void
    {
        if (id === editor.activeSceneId) return;

        // Save current scene state (including currentTimeMs)
        editor.flushToActiveScene();

        // Clear canvas visuals
        canvasRef.clearAllVisuals();

        // Get target scene data before the canvas resets editor.entities via resetMedia
        const targetScene = editor.scenes.find(s => s.id === id)!;

        // Update active scene metadata (for UI reactivity)
        editor.activeSceneId = id;
        editor.mediaName = targetScene.mediaName;
        editor.mediaType = targetScene.mediaType;
        editor.isPlaying = false;
        editor.selectedEntityId = null;
        editor.selectedPathIndex = -1;

        // Load canvas — resetMedia (inside loadVideo/loadImage) will clear entities,
        // then onReady restores them from the scene snapshot
        if (targetScene.file)
            loadSceneIntoCanvas(targetScene.file, id, () => restoreSceneVisuals(targetScene));
    }

    /** Remove a scene; if it was active, switch to the first remaining one */
    function handleRemoveScene(id: string): void
    {
        const wasActive = editor.activeSceneId === id;

        if (wasActive)
        {
            editor.flushToActiveScene();
            canvasRef.clearAllVisuals();
        }

        const nextId = editor.removeScene(id);

        if (wasActive)
        {
            if (nextId)
            {
                const nextScene = editor.scenes.find(s => s.id === nextId)!;
                editor.activeSceneId = nextId;
                editor.mediaName = nextScene.mediaName;
                editor.mediaType = nextScene.mediaType;
                editor.isPlaying = false;
                editor.selectedEntityId = null;
                editor.selectedPathIndex = -1;

                if (nextScene.file)
                    loadSceneIntoCanvas(nextScene.file, nextId, () => restoreSceneVisuals(nextScene));
            }
            else
            {
                // No more scenes
                editor.mediaLoaded = false;
                editor.mediaName = '';
                editor.activeSceneId = null;
            }
        }
    }

    /**
     * Cambia el video (o la imagen) de una escena por otro y conserva la escena:
     * sus blancos, sus contornos y lo que lleva a ella desde otras escenas.
     *
     * Los contornos están en píxeles del archivo sobre el que se dibujaron. Si el
     * nuevo mide distinto (por ejemplo, el optimizado de 1280 × 720 en lugar del
     * original de 1920 × 1080), se ajustan a la medida nueva para que sigan sobre
     * lo mismo. Los tiempos no cambian: el video nuevo debe durar lo mismo.
     * Al guardar se sube el archivo nuevo y el servidor borra el anterior.
     */
    async function handleReplaceScene(id: string, file: File): Promise<void>
    {
        const scene = editor.scenes.find(s => s.id === id);
        if (!scene) return;
        const type: MediaType = file.type.startsWith('video/') ? 'video' : 'image';
        if (type !== scene.mediaType)
        {
            editor.showToast(scene.mediaType === 'video'
                ? 'Esta escena es de video: elige un video para cambiarla.'
                : 'Esta escena es de imagen: elige una imagen para cambiarla.', 'error', 6000);
            return;
        }
        const nuevo = await readMediaInfo(file, type);
        if (nuevo === 'error')
        {
            editor.showToast(`No se pudo leer «${file.name}». La escena quedó como estaba.`, 'error', 6000);
            return;
        }
        const antes = scene.file ? await readMediaInfo(scene.file, scene.mediaType) : 'error';

        // La escena activa tiene sus blancos en el editor: se guardan en la escena antes de cambiarla
        const wasActive = editor.activeSceneId === id;
        if (wasActive)
        {
            editor.flushToActiveScene();
            canvasRef.clearAllVisuals();
        }
        const cur = editor.scenes.find(s => s.id === id)!;

        const sx = antes === 'error' ? 1 : nuevo.w / antes.w;
        const sy = antes === 'error' ? 1 : nuevo.h / antes.h;
        const scale = sx !== 1 || sy !== 1;
        let unreadable = 0;
        const entities: Entity[] = !scale ? cur.entities : cur.entities.map(e => ({
            ...e,
            paths: e.paths.map(p => {
                if (!p.path) return p;
                const r = scaleSvgPath(p.path, sx, sy);
                if (!r.ok) unreadable++;
                return { ...p, path: r.path };
            }),
        }));

        editor.scenes = editor.scenes.map(s => s.id === id
            ? { ...cur, file, mediaName: file.name, mediaType: type, entities }
            : s);
        // Su archivo ya no es el del servidor: al guardar se sube el nuevo
        serverScenes.delete(id);

        if (wasActive)
        {
            const updated = editor.scenes.find(s => s.id === id)!;
            editor.mediaName = updated.mediaName;
            editor.mediaType = updated.mediaType;
            editor.isPlaying = false;
            editor.selectedEntityId = null;
            editor.selectedPathIndex = -1;
            loadSceneIntoCanvas(file, id, () => restoreSceneVisuals(updated));
        }

        // Aviso: qué pasó y qué falta
        const index = editor.scenes.findIndex(s => s.id === id);
        const count = entities.filter(e => e.paths.some(p => !!p.path)).length;
        let msg = `Escena ${index + 1}: ahora usa «${file.name}» y conserva sus ${count} blanco${count === 1 ? '' : 's'}.`;
        let warn = false;
        if (antes === 'error')
        {
            msg += ' No se pudo leer el archivo anterior: revisa que las zonas sigan en su lugar.';
            warn = true;
        }
        else if (scale)
            msg += ` Las zonas se ajustaron de ${antes.w} × ${antes.h} a ${nuevo.w} × ${nuevo.h}.`;
        if (unreadable > 0)
        {
            msg += ` ${unreadable} contorno${unreadable === 1 ? '' : 's'} no se pudo ajustar: revísalo.`;
            warn = true;
        }
        if (type === 'video' && antes !== 'error' && antes.s && nuevo.s && Math.abs(antes.s - nuevo.s) > 0.3)
        {
            const s1 = (n: number) => n.toLocaleString('es', { maximumFractionDigits: 1 });
            msg += ` Ojo: dura ${s1(nuevo.s)} s y el anterior ${s1(antes.s)} s; los blancos aparecen por tiempo, revisa que coincidan.`;
            warn = true;
        }
        msg += ' Para que quede en el servidor: Publicar en servidor → Guardar cambios.';
        editor.showToast(msg, warn ? 'warning' : 'info', 10000);
    }

    // ── Seek ──────────────────────────────────────────────────────────────────

    function doSeek(ms: number): void
    {
        canvasRef.seekTo(ms);
        editor.syncPathIndexToTime();
    }

    // ── Command Bar actions ──────────────────────────────────────────────────

    function handleCmdNewPath(): void
    {
        if (editor.mediaType === 'video')
            editor.createEmptyPath();
        editor.activeTool = 'draw';
    }

    function handleCmdDuplicatePath(): void
    {
        const current = editor.currentPath;
        if (!current || !current.path) return;

        let interpolatedSvg: string | undefined;

        if (editor.hasNextPath)
        {
            const next = editor.nextFilledPath!;
            const startTime = current.frame_time_start_ms;
            const endTime = next.frame_time_start_ms;
            if (endTime > startTime)
            {
                const t = (editor.currentTimeMs - startTime) / (endTime - startTime);
                try
                {
                    const d = interpolatePaths(current.path, next.path, t);
                    interpolatedSvg = wrapPathData(d);
                }
                catch
                {
                    editor.showToast('Interpolacion no disponible. Se creo una copia.', 'warning');
                }
            }
        }

        const newPath = editor.duplicateCurrentPath(interpolatedSvg);
        if (newPath)
        {
            const color = editor.getPathColor(newPath.id);
            canvasRef.addVisualPath(newPath, color);
        }
    }

    function handleCmdDeletePath(): void
    {
        const result = editor.deleteCurrentPath();
        if (result)
            canvasRef.deletePathVisual(result.deletedId);
    }

    /** «Hasta aquí»: el blanco elegido deja de tener silueta desde este momento del video. */
    function handleCmdEndHere(): void
    {
        const nombre = `«${editor.currentEntity?.name || 'El blanco'}»`;
        const plan = editor.endEntityHere();
        if (!plan.ok)
        {
            if (plan.why === 'not-yet')
                editor.showToast(`En este momento ${nombre} todavía no tiene silueta: lleva el video a donde debe terminar.`, 'warning', 6000);
            else if (plan.why === 'already')
                editor.showToast(`${nombre} ya no tiene silueta desde ${segundos(plan.endsAtMs ?? 0)}.`, 'info', 6000);
            return;
        }
        for (const id of plan.removeIds) canvasRef.deletePathVisual(id);
        let msg = `${nombre} tiene silueta hasta ${segundos(plan.atMs)}: desde ahí ya no está y un tiro en ese lugar no cuenta.`;
        if (plan.removedFilled > 0)
            msg += plan.removedFilled === 1
                ? ' Se quitó el path que venía después.'
                : ` Se quitaron los ${plan.removedFilled} paths que venían después.`;
        msg += ' Para que quede en el servidor: Publicar en servidor → Guardar cambios.';
        editor.showToast(msg, 'info', 10000);
    }

    // ── Path / Entity actions ────────────────────────────────────────────────

    function handleDeletePath(id: string): void
    {
        canvasRef.deletePathVisual(id);
        editor.removePath(id);
    }

    function handleDeleteEntity(entityId: string): void
    {
        const pathIds = editor.removeEntity(entityId);
        for (const id of pathIds)
            canvasRef.deletePathVisual(id);
    }

    function handlePathDblClick(id: string): void
    {
        editor.selectPathById(id);
        editor.sidebarOpen = true;
    }

    // ── Export ────────────────────────────────────────────────────────────────

    function handleExport(): void
    {
        // Flush active scene before exporting
        editor.flushToActiveScene();

        const files: HitFile[] = editor.scenes.map(scene =>
        {
            const exportEntities: Entity[] = scene.entities
                .map(e => ({ ...e, paths: e.paths.filter(p => !!p.path) }))
                .filter(e => e.paths.length > 0);

            return {
                id: scene.id,
                file_path: scene.mediaName,
                timeout_sec: 0,
                timeout_action: HitAction.NONE,
                entities: exportEntities,
                video_settings: scene.mediaType === 'video' ? { loop: false } : null,
            };
        });

        const scenario: HitScenario = {
            id: generateId(),
            title: editor.scenes[0]?.mediaName.replace(/\.[^.]+$/, '') || 'scenario',
            description: '',
            viewbox_w: editor.mediaWidth,
            viewbox_h: editor.mediaHeight,
            files,
        };

        const json = JSON.stringify(scenario, null, '\t');
        const blob = new Blob([json], { type: 'application/json' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url;
        a.download = 'scenario.json';
        a.click();
        URL.revokeObjectURL(url);
    }

    // ── Publicar en el servidor ───────────────────────────────────────────────

    let publishing = $state(false);
    let publishMsg = $state('');

        // ── Publicar: cuadro propio de SETIC con nombre y descripción ──
    let publishDlg = $state(false);
    let pubName = $state('');
    let pubDesc = $state('');
    let pubError = $state('');
    let pubBlocked = $state(false);
    let pubStage = $state<'form' | 'working' | 'done' | 'error'>('form');
    let pubCover = $state<Blob | null>(null);
    let pubCoverUrl = $state('');
    /** 'update' = guardar cambios en el escenario que se está editando */
    let pubMode = $state<'create' | 'update'>('create');

    // ── Editar un escenario ya publicado ──────────────────────────────────────
    //
    // Al abrir uno, sus escenas se cargan con el mismo id que tenían: así los
    // objetivos que pasan a otra escena (next_scene_id) siguen funcionando.
    // "Guardar cambios" actualiza ese mismo escenario en el servidor, y solo
    // sube los archivos de escenas nuevas.

    interface EditTarget {
        /** id del escenario en el servidor */
        id: string;
        name: string;
        description: string;
        /** id interno de los datos (HitScenario.id), se conserva */
        dataId: string;
    }

    let editing = $state<EditTarget | null>(null);
    /** Escenas cuyo archivo ya está en el servidor (no se vuelve a subir) */
    let serverScenes = new Set<string>();
    /** Nombres de archivo que ya usa el escenario en el servidor */
    let serverFiles = new Set<string>();
    /** Pantalla de carga al abrir un escenario */
    let opening = $state<{ name: string; msg: string; error: string } | null>(null);
    /** Cómo quedó el escenario la última vez que se abrió o se guardó (para saber si hay cambios sin guardar) */
    let savedSnapshot: string | null = null;

    // Si se quitan todas las escenas, se vuelve al inicio y se deja de editar
    $effect(() => {
        if (editor.scenes.length === 0 && !opening) editing = null;
    });

    async function openForEdit(summary: ScenarioSummary): Promise<void>
    {
        if (!canUseBuilder(get(session))) return;
        opening = { name: summary.name, msg: 'Abriendo…', error: '' };
        try {
            const sc = await getScenario(summary.id);
            const data = sc.data;
            if (!data || !Array.isArray(data.files) || data.files.length === 0)
                throw new Error('Este escenario no tiene escenas que se puedan editar en el Builder.');

            // 1. Bajar el archivo de cada escena
            const scenes: SceneData[] = [];
            for (let i = 0; i < data.files.length; i++) {
                const f = data.files[i];
                opening = { ...opening!, msg: `Descargando ${f.file_path} (${i + 1} de ${data.files.length})…` };
                const file = await downloadMedia(sc.id, f.file_path);
                const raw = f as any;
                const entities: Entity[] = (f.entities?.length ? f.entities : convertLegacyPaths(raw.paths ?? []))
                    .map(e => ({ ...e, paths: e.paths.map(p => ({ ...p, id: p.id || generateId() })) }));
                scenes.push({
                    id: f.id || generateId(),
                    file,
                    mediaName: f.file_path,
                    mediaType: file.type.startsWith('video/') ? 'video' : 'image',
                    entities,
                    entityColors: Object.fromEntries(entities.map((e, k) => [e.id, ENTITY_COLORS[k % ENTITY_COLORS.length]])),
                    colorIndex: entities.length,
                    currentTimeMs: 0,
                });
            }

            // 2. Reemplazar lo que haya en el editor por este escenario
            if (editor.scenes.length > 0) canvasRef.clearAllVisuals();
            editor.scenes = scenes;
            serverScenes = new Set(scenes.map(s => s.id));
            serverFiles = new Set(sc.media.map(m => m.fileName));
            editing = {
                id: sc.id,
                name: sc.name,
                description: sc.description ?? '',
                dataId: data.id || generateId(),
            };
            savedSnapshot = JSON.stringify(exportFiles(undefined, false));

            // 3. Mostrar la primera escena con sus objetivos
            const first = scenes[0];
            editor.activeSceneId = first.id;
            editor.mediaName = first.mediaName;
            editor.mediaType = first.mediaType;
            editor.isPlaying = false;
            editor.selectedEntityId = null;
            editor.selectedPathIndex = -1;
            loadSceneIntoCanvas(first.file!, first.id, () => {
                restoreSceneVisuals(first);
                if (first.entities.length > 0) editor.sidebarOpen = true;
            });
            opening = null;
        } catch (e) {
            opening = { ...opening!, error: (e as Error).message };
        }
    }

    /**
     * Nombre con el que cada escena queda en el servidor, y los archivos que
     * hay que subir. Con keepServer, las escenas que ya están en el servidor
     * conservan su nombre y no se suben; las demás reciben un nombre que no
     * choca con ningún otro (el servidor reemplaza un archivo si se repite).
     */
    function planNames(keepServer: boolean): { names: Map<string, string>; uploads: File[] }
    {
        const taken = new Set<string>([COVER_NAME]);
        const names = new Map<string, string>();
        const uploads: File[] = [];
        if (keepServer) {
            for (const scene of editor.scenes) {
                if (!serverScenes.has(scene.id)) continue;
                names.set(scene.id, scene.mediaName);
                taken.add(scene.mediaName);
            }
            for (const name of serverFiles) taken.add(name);
        }
        for (const scene of editor.scenes) {
            if (names.has(scene.id) || !scene.file) continue;
            const fileName = uniqueName(scene.mediaName, taken);
            taken.add(fileName);
            names.set(scene.id, fileName);
            uploads.push(fileName === scene.file.name
                ? scene.file
                : new File([scene.file], fileName, { type: scene.file.type }));
        }
        return { names, uploads };
    }

    /**
     * Escenas listas para guardar: la activa toma sus objetivos del editor.
     * Con live = false cada escena usa su propia copia (recién abierto el
     * escenario, antes de que la escena activa termine de cargar).
     */
    function exportFiles(names?: Map<string, string>, live = true): HitFile[]
    {
        return editor.scenes.map(scene => {
            const source = live && scene.id === editor.activeSceneId
                ? editor.entities
                : scene.entities;

            const exportEntities: Entity[] = source
                .map(e => ({ ...e, paths: e.paths.filter(p => !!p.path) }))
                .filter(e => e.paths.length > 0);

            return {
                id: scene.id,
                file_path: names?.get(scene.id) ?? scene.mediaName,
                timeout_sec: 0,
                timeout_action: HitAction.NONE,
                entities: exportEntities,
                video_settings: scene.mediaType === 'video' ? { loop: false } : null,
            };
        });
    }

    /** Guardar cambios: actualiza el mismo escenario en el servidor. */
    async function doSave(name: string, description: string): Promise<void>
    {
        const target = editing;
        if (!target) return;
        publishing = true;
        publishMsg = '';

        try {
            // Solo se suben las escenas nuevas, con un nombre que no choque
            const { names, uploads } = planNames(true);
            const files = exportFiles(names);
            const scenario: HitScenario = {
                id: target.dataId,
                title: name,
                description,
                viewbox_w: editor.mediaWidth,
                viewbox_h: editor.mediaHeight,
                files,
            };

            // 1. Archivos de las escenas nuevas
            for (let i = 0; i < uploads.length; i++) {
                publishMsg = `Subiendo ${uploads[i].name} (${i + 1}/${uploads.length})...`;
                await uploadMedia(target.id, uploads[i]);
            }

            // 2. Portada (reemplaza la anterior)
            if (pubCover) {
                publishMsg = 'Subiendo portada...';
                await uploadMedia(target.id, new File([pubCover], COVER_NAME, { type: 'image/jpeg' }));
            }

            // 3. Objetivos y escenas. El servidor borra los archivos que ya no usa ninguna escena.
            publishMsg = 'Guardando cambios...';
            await updateScenario(target.id, { name, description, data: scenario, pruneMedia: true });

            // Lo subido ya está en el servidor: el próximo guardado no lo repite
            markSaved(target.id, name, description, target.dataId, names);
            publishMsg = '';
            pubStage = 'done';
        } catch (e) {
            publishMsg = '';
            pubError = (e as Error).message;
            pubStage = 'error';
        } finally {
            publishing = false;
        }
    }

    /** Después de guardar o publicar: lo que hay en el editor es ese escenario del servidor. */
    function markSaved(id: string, name: string, description: string, dataId: string, names: Map<string, string>): void
    {
        // El archivo de cada escena queda con el mismo nombre que tiene en el servidor
        editor.scenes = editor.scenes.map(s => {
            const fileName = names.get(s.id);
            if (!fileName || fileName === s.mediaName) return s;
            const file = s.file ? new File([s.file], fileName, { type: s.file.type }) : s.file;
            return { ...s, mediaName: fileName, file };
        });
        const active = editor.scenes.find(s => s.id === editor.activeSceneId);
        if (active) editor.mediaName = active.mediaName;
        serverScenes = new Set(editor.scenes.map(s => s.id));
        serverFiles = new Set([...editor.scenes.map(s => s.mediaName), COVER_NAME]);
        editing = { id, name, description, dataId };
        savedSnapshot = JSON.stringify(exportFiles());
    }

    // ── Volver al inicio ──────────────────────────────────────────────────────

    /** Pregunta antes de volver cuando hay cambios sin guardar */
    let backDlg = $state(false);
    /** "Guardar cambios" desde esa pregunta: al terminar de guardar, vuelve al inicio */
    let homeAfterSave = $state(false);

    /**
     * ¿Se perdería algo al cerrar el escenario? Si se abrió del servidor (o ya
     * se publicó): si cambió algo desde entonces. Si es nuevo: si ya tiene objetivos.
     */
    function hasUnsavedChanges(): boolean
    {
        if (editor.scenes.length === 0) return false;
        if (!editing) return exportFiles().some(f => f.entities.length > 0);
        // Una escena con su archivo cambiado (o nueva) todavía no está en el servidor
        if (editor.scenes.some(s => !serverScenes.has(s.id))) return true;
        return JSON.stringify(exportFiles()) !== savedSnapshot;
    }

    function askGoHome(): void
    {
        if (hasUnsavedChanges()) backDlg = true;
        else goHome();
    }

    /** Cierra el escenario y deja el Builder como recién abierto (la lista se vuelve a cargar). */
    function goHome(): void
    {
        backDlg = false;
        homeAfterSave = false;
        canvasRef?.pauseVideo();
        canvasRef?.clearAllVisuals();
        editor.resetMedia();
        editor.scenes = [];
        editor.activeSceneId = null;
        editor.mediaLoaded = false;
        editor.mediaName = '';
        editor.setTool('none');
        editor.closeSidebar();
        editing = null;
        savedSnapshot = null;
        serverScenes = new Set();
        serverFiles = new Set();
        // Lo que se descartó no debe reaparecer si luego se abre un archivo con el mismo nombre
        clearWorkspace();
    }

    async function saveFromBack(): Promise<void>
    {
        backDlg = false;
        await handlePublish();
        homeAfterSave = true;
    }

    /** Cerrar la pestaña, recargar o la flecha atrás del navegador con cambios sin guardar: el navegador pregunta. */
    function handleBeforeUnload(e: BeforeUnloadEvent): void
    {
        if (!hasUnsavedChanges()) return;
        e.preventDefault();
        e.returnValue = '';
    }

    function countTargets(): number {
        return editor.entities.length
            + editor.scenes.filter(s => s.id !== editor.activeSceneId)
                .reduce((a, s) => a + s.entities.length, 0);
    }

    async function handlePublish(): Promise<void> {
        if (editor.scenes.length === 0) return;
        homeAfterSave = false;

        // Congelar el cuadro actual y tomarlo como portada
        canvasRef?.pauseVideo();
        pubCover = (await canvasRef?.captureFrame()) ?? null;
        if (pubCoverUrl) URL.revokeObjectURL(pubCoverUrl);
        pubCoverUrl = pubCover ? URL.createObjectURL(pubCover) : '';

        pubMode = editing ? 'update' : 'create';
        pubName = editing?.name ?? (editor.scenes[0]?.mediaName.replace(/\.[^.]+$/, '') || 'escenario');
        pubDesc = editing?.description ?? '';
        pubBlocked = countTargets() === 0;
        pubError = pubBlocked
            ? 'No hay objetivos trazados. Dibuja al menos uno antes de publicar.'
            : '';
        pubStage = 'form';
        publishDlg = true;
    }

    /** mode: 'update' guarda en el mismo escenario; 'create' publica uno nuevo (o una copia). */
    function confirmPublish(mode: 'create' | 'update' = 'create'): void {
        const name = pubName.trim();
        if (!name) {
            pubError = 'Ponle un nombre al escenario.';
            return;
        }
        pubMode = mode;
        pubStage = 'working';
        if (mode === 'update') doSave(name, pubDesc.trim());
        else doPublish(name, pubDesc.trim());
    }

    async function doPublish(name: string, description: string): Promise<void>
    {

        publishing = true;
        publishMsg = '';

        try {
            // La escena activa tiene sus entidades en editor.entities; las demás,
            // en su propia copia. Hay que tomar de cada sitio lo que corresponde.
            const { names, uploads } = planNames(false);
            const files = exportFiles(names);

            const scenario: HitScenario = {
                id: generateId(),
                title: name,
                description,
                viewbox_w: editor.mediaWidth,
                viewbox_h: editor.mediaHeight,
                files,
            };

            // 2. Crear el escenario en el servidor
            publishMsg = 'Creando escenario...';
            const saved = await saveScenario(name, 'full', scenario, description);

            // 3. Subir los archivos de cada escena
            for (let i = 0; i < uploads.length; i++) {
                publishMsg = `Subiendo ${uploads[i].name} (${i + 1}/${uploads.length})...`;
                await uploadMedia(saved.id, uploads[i]);
            }

            // 4. Portada
            if (pubCover) {
                publishMsg = 'Subiendo portada...';
                await uploadMedia(saved.id, new File([pubCover], COVER_NAME, { type: 'image/jpeg' }));
            }

            // Desde ahora se edita el escenario recién publicado: el próximo
            // "Publicar" guarda cambios en él en vez de crear un duplicado.
            markSaved(saved.id, name, description, scenario.id, names);
            publishMsg = '';
            pubStage = 'done';
        } catch (e) {
            publishMsg = '';
            pubError = (e as Error).message;
            pubStage = 'error';
        } finally {
            publishing = false;
        }
    }

    // ── Import ────────────────────────────────────────────────────────────────

    function handleImportJson(e: Event): void
    {
        const file = (e.currentTarget as HTMLInputElement).files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (ev) =>
        {
            try
            {
                const scenario = JSON.parse(ev.target?.result as string) as HitScenario;
                if (!scenario.files || scenario.files.length === 0) return;

                const hitFile = scenario.files.find(f => f.file_path === editor.mediaName)
                    ?? scenario.files[0];

                applyImportedFile(hitFile);
            }
            catch { /* invalid JSON */ }
        };
        reader.readAsText(file);
        (e.currentTarget as HTMLInputElement).value = '';
    }

    function applyImportedFile(hitFile: HitFile): void
    {
        // Clear existing
        for (const entity of [...editor.entities])
        {
            const pathIds = editor.removeEntity(entity.id);
            for (const id of pathIds)
                canvasRef.deletePathVisual(id);
        }

        // Check if new format (entities) or legacy (paths)
        const raw = hitFile as any;
        const entities: Entity[] = hitFile.entities?.length
            ? hitFile.entities
            : convertLegacyPaths(raw.paths ?? []);

        // Add entities and render paths
        for (const entity of entities)
        {
            const color = editor.nextColor();
            const entityId = entity.id || generateId();

            const newEntity: Entity = {
                ...entity,
                id: entityId,
                paths: entity.paths.map(p => ({
                    ...p,
                    id: p.id || generateId(),
                })),
            };

            editor.entities = [...editor.entities, newEntity];
            editor.entityColors = { ...editor.entityColors, [entityId]: color };

            for (const ep of newEntity.paths)
                if (ep.path) canvasRef.addVisualPath(ep, color);
        }

        if (entities.length > 0)
            editor.sidebarOpen = true;
    }

    /** Convert legacy flat HitPath[] to Entity[] grouped by (action, score, next_scene_id) */
    function convertLegacyPaths(paths: any[]): Entity[]
    {
        const groups = new Map<string, { paths: any[]; first: any }>();

        for (const p of paths)
        {
            if (!p.path) continue;
            const key = `${p.action}_${p.score}_${p.next_scene_id ?? ''}`;
            if (!groups.has(key))
                groups.set(key, { paths: [], first: p });
            groups.get(key)!.paths.push(p);
        }

        return [...groups.values()].map(({ paths: gPaths, first }) => ({
            id: generateId(),
            name: first.label || 'Importado',
            hit_action: first.action ?? HitAction.SCORE,
            score: first.score ?? 0,
            next_scene_id: first.next_scene_id ?? '',
            paths: gPaths.map((p: any) =>
            {
                let startMs = p.frame_time_ms ?? 0;
                if ('frame_time_sec' in p && p.frame_time_sec !== undefined)
                    startMs = Math.round(p.frame_time_sec * 1000);

                return {
                    id: p.id || generateId(),
                    frame_time_start_ms: startMs,
                    frame_time_end_ms: 0,
                    path: p.path,
                };
            }),
        }));
    }

    function triggerImportJson(): void
    {
        jsonInputEl.click();
    }

    // ── Cancel draw on click outside canvas ─────────────────────────────────

    function handleGlobalPointerDown(e: PointerEvent): void
    {
        if (editor.activeTool !== 'draw') return;
        const target = e.target as HTMLElement;
        if (target.closest('canvas')) return;
        editor.cancelPendingDraw();
    }

    // ── Keyboard shortcuts (video) ────────────────────────────────────────────

    function handleKeydown(e: KeyboardEvent): void
    {
        if (backDlg)
        {
            if (e.key === 'Escape') backDlg = false;
            return;
        }
        if (editor.mediaType !== 'video' || !editor.mediaLoaded) return;
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;

        switch (e.key)
        {
            case ' ':
                e.preventDefault();
                if (editor.isPlaying) canvasRef.pauseVideo();
                else canvasRef.playVideo();
                break;
            case 'ArrowLeft':
                e.preventDefault();
                doSeek(editor.currentTimeMs - (e.shiftKey ? 1000 : 100));
                break;
            case 'ArrowRight':
                e.preventDefault();
                doSeek(editor.currentTimeMs + (e.shiftKey ? 1000 : 100));
                break;
        }
    }
</script>

<svelte:window onkeydown={handleKeydown} onpointerdown={handleGlobalPointerDown} onbeforeunload={handleBeforeUnload} />

<!-- Full-screen flex column layout -->
<div class="flex flex-col h-screen">

    <!-- Barra de escenas, con el botón para volver al inicio a la izquierda.
         z-[45]: por encima del fondo que cierra el panel lateral, así el botón y
         las pestañas (cambiar de escena o arrastrarlas para ordenar) funcionan
         con un solo clic aunque el panel esté abierto -->
    {#if editor.scenes.length > 0}
        <div class="flex shrink-0">
            <button
                class="relative z-[45] flex items-center gap-1.5 px-3 h-9 shrink-0 text-xs font-semibold text-surface-200
                       bg-surface-950 border-b border-r border-surface-700
                       hover:bg-surface-800 hover:text-white transition-colors"
                onclick={askGoHome}
                title="Volver al inicio (lista de escenarios)"
            >
                <ArrowLeft size={14} />
                <span>Volver</span>
            </button>
            <div class="relative z-[45] flex-1 min-w-0">
                <SceneBar
                    onAddScene={handleAddScene}
                    onSwitchScene={handleSwitchScene}
                    onRemoveScene={handleRemoveScene}
                    onReplaceScene={handleReplaceScene}
                />
            </div>
        </div>
    {/if}

    <!-- Canvas area: grows to fill remaining space -->
    <div class="flex-1 min-h-0 relative">
        <Canvas
            bind:this={canvasRef}
            onPathDblClick={handlePathDblClick}
        />
        <!-- Vista previa: el escenario como lo jugará el tirador (abajo a la izquierda) -->
        {#if editor.scenes.length > 0}
            <ScenarioPreview />
        {/if}
    </div>

    <!-- Command bar: visible when media is loaded -->
    {#if editor.mediaLoaded}
        <CommandBar
            onNewPath={handleCmdNewPath}
            onDuplicatePath={handleCmdDuplicatePath}
            onDeletePath={handleCmdDeletePath}
            onEndHere={handleCmdEndHere}
        />
    {/if}

    <!-- Timeline: only visible when a video is loaded -->
    {#if editor.mediaType === 'video' && editor.mediaLoaded}
        <VideoTimeline
            onSeek={doSeek}
            onPlay={() => canvasRef.playVideo()}
            onPause={() => canvasRef.pauseVideo()}
        />
    {/if}

</div>

<!-- Bienvenida (hasta que se carga la primera escena). Trae su propio botón de sesión. -->
{#if editor.scenes.length === 0}
    <BuilderHome onFile={handleAddScene} onEdit={openForEdit} />
{:else}
    <!-- Sesión y botón Salir, flotando abajo a la izquierda (como el 27 de octubre) -->
    <UserBadge />
{/if}

<!-- Abriendo un escenario publicado -->
{#if opening}
    <div class="fixed inset-0 z-[450] flex items-center justify-center bg-black/75">
        <div class="bg-surface-800 rounded-xl p-6 w-full max-w-md mx-4 shadow-2xl border border-surface-600">
            {#if opening.error}
                <h3 class="text-lg font-semibold text-red-400 mb-3">No se pudo abrir «{opening.name}»</h3>
                <p class="text-sm text-surface-300">{opening.error}</p>
                <div class="flex justify-end mt-5">
                    <button
                        class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-300 transition-colors"
                        onclick={() => (opening = null)}
                    >
                        Cerrar
                    </button>
                </div>
            {:else}
                <h3 class="text-lg font-semibold text-surface-100 mb-4">Abriendo «{opening.name}»</h3>
                <p class="text-sm text-surface-300">{opening.msg}</p>
                <div class="mt-4 h-1.5 rounded-full bg-surface-700 overflow-hidden">
                    <div class="h-full w-1/3 bg-green-500 rounded-full pub-bar"></div>
                </div>
                <p class="text-xs text-surface-500 mt-4">Los videos se descargan del servidor; puede tardar un poco.</p>
            {/if}
        </div>
    </div>
{/if}

<!-- Hidden JSON input (always in DOM so import works when media is loaded) -->
<input
    bind:this={jsonInputEl}
    type="file"
    accept=".json,application/json"
    class="hidden"
    onchange={handleImportJson}
/>

<!-- Entity sidebar (tools + entities) -->
{#if editor.mediaLoaded}
    <EntitySidebar
        onDeletePath={handleDeletePath}
        onDeleteEntity={handleDeleteEntity}
        onExport={handleExport}
        onPublish={handlePublish}
        {publishing}
        onImport={triggerImportJson}
    />
{/if}

<!-- Toast notification -->
{#if editor.toastMessage}
    <div
        class="fixed top-4 left-1/2 -translate-x-1/2 z-[300] px-4 py-2.5 rounded-lg shadow-xl text-sm font-medium
               max-w-[min(92vw,46rem)] w-max text-center leading-snug
               transition-opacity duration-300 pointer-events-none
               {editor.toastType === 'warning' ? 'bg-amber-600 text-white' :
                editor.toastType === 'error' ? 'bg-red-600 text-white' :
                'bg-surface-700 text-surface-200'}"
    >
        {editor.toastMessage}
    </div>
{/if}

<!-- Restore dialog -->
{#if restoreDialog.show}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
        <div class="bg-surface-800 rounded-xl p-6 max-w-md mx-4 shadow-2xl border border-surface-600">
            <h3 class="text-lg font-semibold text-surface-100 mb-2">Trabajo guardado encontrado</h3>
            <p class="text-sm text-surface-300 mb-4">
                Se encontró trabajo guardado del archivo
                <span class="font-mono text-primary-400">{restoreDialog.currentMediaName}</span>.
                ¿Deseas restaurarlo sobre el archivo actual?
            </p>
            <div class="flex gap-3 justify-end">
                <button
                    class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-300 transition-colors"
                    onclick={handleRestoreDecline}
                >
                    Empezar limpio
                </button>
                <button
                    class="px-4 py-2 rounded-lg text-sm bg-primary-600 hover:bg-primary-500 text-white transition-colors"
                    onclick={handleRestoreAccept}
                >
                    Restaurar
                </button>
            </div>
        </div>
    </div>
{/if}

<!-- Volver al inicio con cambios sin guardar -->
{#if backDlg}
    <div class="fixed inset-0 z-[400] flex items-center justify-center bg-black/70">
        <div class="bg-surface-800 rounded-xl p-6 w-full max-w-lg mx-4 shadow-2xl border border-surface-600"
             role="dialog" aria-modal="true" aria-labelledby="back-title">
            <h3 id="back-title" class="text-lg font-semibold text-surface-100 mb-2">¿Volver al inicio?</h3>
            <p class="text-sm text-surface-300">
                {#if editing}
                    Hay cambios sin guardar en <span class="font-semibold text-surface-100">«{editing.name}»</span>.
                    Si vuelves ahora, se pierden.
                {:else}
                    Este escenario todavía no está publicado. Si vuelves ahora, se pierde lo que trazaste.
                {/if}
            </p>
            <div class="flex flex-wrap gap-3 justify-end mt-5">
                <button
                    class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-300 transition-colors"
                    onclick={() => (backDlg = false)}
                >
                    Cancelar
                </button>
                <button
                    class="px-4 py-2 rounded-lg text-sm bg-red-700 hover:bg-red-600 text-white transition-colors"
                    onclick={goHome}
                >
                    Volver sin guardar
                </button>
                <button
                    class="px-4 py-2 rounded-lg text-sm bg-green-600 hover:bg-green-500 text-white transition-colors"
                    onclick={saveFromBack}
                >
                    {editing ? 'Guardar cambios' : 'Publicar'}
                </button>
            </div>
        </div>
    </div>
{/if}

<!-- Publicar: formulario, progreso y resultado -->
{#if publishDlg}
    <div class="fixed inset-0 z-[400] flex items-center justify-center bg-black/70">
        <div class="bg-surface-800 rounded-xl p-6 w-full max-w-md mx-4 shadow-2xl border border-surface-600">
            {#if pubStage === 'form'}
                <h3 class="text-lg font-semibold text-surface-100 mb-1">
                    {pubMode === 'update' ? 'Guardar cambios' : 'Publicar escenario'}
                </h3>
                {#if pubMode === 'update'}
                    <p class="text-sm text-surface-400 mb-4">
                        Se actualiza este mismo escenario en todos los polígonos; su historial se conserva.
                    </p>
                {:else}
                    <div class="mb-3"></div>
                {/if}

                {#if pubCoverUrl}
                    <img src={pubCoverUrl} alt="Portada" class="w-full rounded-lg border border-surface-600 mb-1" />
                    <p class="text-xs text-surface-500 mb-4">
                        Portada: el cuadro que tienes en pantalla. Para cambiarla, cancela, busca otro momento del video y vuelve a publicar.
                    </p>
                {/if}

                <label class="block text-xs font-semibold text-surface-400 uppercase tracking-wide mb-1" for="pub-name">
                    Nombre
                </label>
                <input
                    id="pub-name"
                    bind:value={pubName}
                    maxlength="80"
                    onkeydown={(e) => e.stopPropagation()}
                    class="w-full px-3 py-2 mb-4 rounded-lg bg-surface-900 border border-surface-600 text-surface-100 text-sm"
                />

                <label class="block text-xs font-semibold text-surface-400 uppercase tracking-wide mb-1" for="pub-desc">
                    Descripción del ejercicio
                </label>
                <textarea
                    id="pub-desc"
                    bind:value={pubDesc}
                    rows="4"
                    maxlength="500"
                    onkeydown={(e) => e.stopPropagation()}
                    placeholder="Ej.: Toma de rehenes en local comercial. El tirador debe neutralizar al secuestrador sin herir a la rehén."
                    class="w-full px-3 py-2 rounded-lg bg-surface-900 border border-surface-600 text-surface-100 text-sm resize-none"
                ></textarea>
                <p class="text-xs text-surface-500 text-right mt-1">{pubDesc.length}/500</p>

                {#if pubError}
                    <p class="text-sm text-red-400 mt-2">{pubError}</p>
                {/if}

                <div class="flex gap-3 justify-end mt-5">
                    <button
                        class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-300 transition-colors"
                        onclick={() => (publishDlg = false)}
                    >
                        Cancelar
                    </button>
                    {#if pubMode === 'update'}
                        <button
                            class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-200 transition-colors disabled:opacity-50"
                            onclick={() => confirmPublish('create')}
                            disabled={pubBlocked}
                            title="Publica una copia nueva y deja el original como estaba"
                        >
                            Guardar como nuevo
                        </button>
                        <button
                            class="px-4 py-2 rounded-lg text-sm bg-green-600 hover:bg-green-500 text-white transition-colors disabled:opacity-50"
                            onclick={() => confirmPublish('update')}
                            disabled={pubBlocked}
                        >
                            Guardar cambios
                        </button>
                    {:else}
                        <button
                            class="px-4 py-2 rounded-lg text-sm bg-green-600 hover:bg-green-500 text-white transition-colors disabled:opacity-50"
                            onclick={() => confirmPublish('create')}
                            disabled={pubBlocked}
                        >
                            Publicar
                        </button>
                    {/if}
                </div>
            {:else if pubStage === 'working'}
                <h3 class="text-lg font-semibold text-surface-100 mb-4">{pubMode === 'update' ? 'Guardando cambios…' : 'Publicando…'}</h3>
                <p class="text-sm text-surface-300">{publishMsg || 'Preparando…'}</p>
                <div class="mt-4 h-1.5 rounded-full bg-surface-700 overflow-hidden">
                    <div class="h-full w-1/3 bg-green-500 rounded-full pub-bar"></div>
                </div>
                <p class="text-xs text-surface-500 mt-4">No cierres esta ventana hasta que termine.</p>
            {:else if pubStage === 'done'}
                <h3 class="text-lg font-semibold text-green-400 mb-3">
                    {pubMode === 'update' ? 'Cambios guardados' : 'Escenario publicado'}
                </h3>
                <p class="text-sm text-surface-300">
                    <span class="font-semibold text-surface-100">{pubName}</span>
                    {pubMode === 'update'
                        ? 'quedó actualizado. Los polígonos ven los cambios la próxima vez que lo abran.'
                        : 'ya aparece en la lista de escenarios de todos los polígonos.'}
                </p>
                <p class="text-xs text-surface-500 mt-3">
                    {homeAfterSave
                        ? 'Al presionar Listo vuelves al inicio.'
                        : 'Si sigues editando, «Publicar» guarda los cambios en este mismo escenario.'}
                </p>
                <div class="flex justify-end mt-5">
                    <button
                        class="px-4 py-2 rounded-lg text-sm bg-green-600 hover:bg-green-500 text-white transition-colors"
                        onclick={() => { publishDlg = false; if (homeAfterSave) goHome(); }}
                    >
                        Listo
                    </button>
                </div>
            {:else if pubStage === 'error'}
                <h3 class="text-lg font-semibold text-red-400 mb-3">
                    {pubMode === 'update' ? 'No se pudieron guardar los cambios' : 'No se pudo publicar'}
                </h3>
                <p class="text-sm text-surface-300">{pubError}</p>
                <div class="flex gap-3 justify-end mt-5">
                    <button
                        class="px-4 py-2 rounded-lg text-sm bg-surface-700 hover:bg-surface-600 text-surface-300 transition-colors"
                        onclick={() => (publishDlg = false)}
                    >
                        Cerrar
                    </button>
                    <button
                        class="px-4 py-2 rounded-lg text-sm bg-green-600 hover:bg-green-500 text-white transition-colors"
                        onclick={() => { pubError = ''; pubStage = 'form'; }}
                    >
                        Volver
                    </button>
                </div>
            {/if}
        </div>
    </div>
{/if}

<style>
    .pub-bar {
        animation: pubSlide 1.2s ease-in-out infinite;
    }
    @keyframes pubSlide {
        0% { transform: translateX(-100%); }
        100% { transform: translateX(300%); }
    }
</style>
