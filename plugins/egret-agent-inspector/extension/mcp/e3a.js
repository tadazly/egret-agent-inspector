// MCP 和 DevTools 共用同一份投影。只读上一帧的矩阵，不推进动画、不切换帧缓冲。
(function () {
    let cached;
    function snapshot() {
        const adapter = window.e3a;
        if (adapter?.mode !== "direct") return null;
        if (cached?.adapter === adapter) return cached;
        const stage = adapter.screenCanvas?.root || window.egret?.lifecycle?.stage;
        const roots = new Map(), detached = [], planes = [];
        const views = adapter.getActiveViews?.() || [];
        // 新接口可直接枚举 UI 平面。高亮随帧更新时，避免扫描场景中的每个模型。
        const canvases = views.length && adapter.getCanvases?.();
        const registered = canvases ? Array.from(canvases) : null;
        for (const [index, view] of views.entries()) {
            const add = node => {
                if (!node.isEgretCanvas || !node.root || node.root === stage) return;
                if (node.layers && view.camera.layers && !node.layers.test(view.camera.layers)) return;
                const entry = { plane: node, view, index };
                roots.set(node.root, entry);
                planes.push(entry);
            };
            if (registered) {
                for (const node of registered) {
                    if (node.root === stage) continue;
                    for (let p = node; p && p.visible !== false; p = p.parent) {
                        if (p === view.scene) { add(node); break; }
                    }
                }
            } else view.scene.traverseVisible(add);
        }
        // 原舞台内的对象保持原有父链。独立平面只补最外层根，不改变游戏对象。
        for (const root of roots.keys()) {
            if (root.stage) continue;
            let p = root.parent;
            while (p && !roots.has(p) && p !== stage) p = p.parent;
            if (!p) detached.push(root);
        }
        cached = { adapter, roots, stage, views, planes, detached };
        // 一次同步遍历只扫描一次 Three 场景。下一次等待、操作或切图重新读取。
        Promise.resolve().then(() => { cached = null; });
        return cached;
    }

    function locate(o) {
        const state = snapshot();
        if (!state?.roots.size) return null;
        for (let cur = o; cur; cur = cur.parent) {
            const entry = state.roots.get(cur);
            if (entry) return entry;
        }
        return null;
    }

    function extraRoots(o) {
        if (!o || o.parent || o.stageWidth === undefined) return null;
        const state = snapshot();
        return state && state.stage === o ? state.detached : null;
    }

    function parentOf(o) {
        if (o.parent || o.stage) return o.parent;
        const state = snapshot();
        return state?.detached.includes(o) ? state.stage : null;
    }

    function info({ plane, view, index }) {
        return { view: index, canvasId: plane.id, rootHash: plane.root.hashCode,
            anchorHash: view.anchor?.hashCode, renderOrder: plane.renderOrder };
    }

    // Sutherland-Hodgman。先按画布局部边界裁剪，再在齐次空间裁剪穿过近裁面或视口边缘的四边形。
    function clip(poly, distance) {
        const result = [];
        let prev = poly[poly.length - 1];
        for (const cur of poly) {
            const a = distance(prev), b = distance(cur);
            if ((a < 0) !== (b < 0)) result.push(prev.map((v, i) => v + (cur[i] - v) * a / (a - b)));
            if (b >= 0) result.push(cur);
            prev = cur;
        }
        return result;
    }

    function project(o, entry) {
        const { plane, view } = entry;
        const { adapter, stage } = snapshot();
        const surface = adapter.renderer.domElement;
        const root = plane.root;
        let r = o.getTransformedBounds(o);
        if (r.width < 2 || r.height < 2) r = { x: 0, y: 0, width: o.width, height: o.height };
        if (!(r.width > 0 && r.height > 0 && surface.width && surface.height)) return null;
        const m = plane.displayMatrix;
        const sc = root.scrollRect;
        let poly = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
            let x = r.x + u * r.width, y = r.y + v * r.height;
            if (o !== root) {
                const world = o.localToGlobal(x, y);
                const local = root.globalToLocal(world.x, world.y);
                x = local.x; y = local.y;
            }
            x -= sc?.x || 0; y -= sc?.y || 0;
            return [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty];
        });
        if (plane.width != null && plane.height != null) {
            for (const d of [p => p[0], p => plane.width - p[0], p => p[1], p => plane.height - p[1]])
                poly = clip(poly, d);
        }
        const camera = view.camera;
        const mat = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(plane.matrixWorld).elements;
        poly = poly.map(([x, y]) => [0, 1, 2, 3].map(i => mat[i] * x - mat[4 + i] * y + mat[12 + i]));
        for (let i = 0; i < 3; i++) {
            poly = clip(poly, p => p[3] + p[i]);
            poly = clip(poly, p => p[3] - p[i]);
        }
        const vp = view.viewport;
        poly = poly.map(([x, y, , w]) => [vp.x + (1 + x / w) * vp.width / 2, vp.y + (1 - y / w) * vp.height / 2]);
        if (vp.x < 0 || vp.y < 0 || vp.x + vp.width > surface.width || vp.y + vp.height > surface.height) {
            for (const d of [p => p[0], p => surface.width - p[0], p => p[1], p => surface.height - p[1]])
                poly = clip(poly, d);
        }
        // CSS 缩放和 DPR 已包含在 WebTouchHandler 中。此处仅反算主画布的舞台矩阵，
        // 避免 backing size 取整或额外留边让点击位置偏移。
        const s = adapter.screenCanvas?.displayMatrix;
        const det = s && s.a * s.d - s.b * s.c;
        const points = poly.map(([x, y]) => {
            if (!det) return { x: x * stage.stageWidth / surface.width, y: y * stage.stageHeight / surface.height };
            x -= s.tx; y -= s.ty;
            return { x: (s.d * x - s.c * y) / det, y: (s.a * y - s.b * x) / det };
        });
        if (points.length < 3 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
        return points;
    }

    function stats() {
        const state = snapshot();
        if (!state) return null;
        const { adapter, views, planes } = state;
        const s = adapter.stats || {};
        const data = { mode: adapter.mode, threeRevision: adapter.revision, frames: s.frames,
            uiDraws: s.uiDraws, suspended: s.suspended, unsupported: s.unsupported,
            activeViews: views.length, worldCanvases: planes.length, screenCanvas: !!adapter.screenCanvas,
            planes: planes.slice(0, 20).map(info) };
        try {
            const { info, domElement } = adapter.renderer;
            data.drawingBuffer = { width: domElement.width, height: domElement.height };
            data.geometries = info.memory.geometries;
            data.textures = info.memory.textures;
        } catch (e) {} // 启动中尚无 renderer
        return data;
    }
    window.__egretInspectorE3A = { locate, project, info, stats, extraRoots, parentOf };
})();
