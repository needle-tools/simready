// @ts-check
import {Matrix4, Raycaster, Vector3} from 'three';
import {pickDragBody} from '../three/pointerDrag.js';

/** @typedef {import('@needle-tools/engine').NEPointerEvent} SpatialEvent */
/** @typedef {import('three').Object3D} Object3D */
/** @typedef {import('../three/pointerDrag.js').PointerDragController} PointerDragController */

/**
 * Grab a SimReady body with a Needle Engine spatial pointer. The hit stays at
 * its original distance along that pointer's world-space ray as the ray moves.
 * @template {PointerDragController} C
 * @param {{context:Pick<import('@needle-tools/engine').Context,'input'|'xrSession'>,
 * controller:C|(()=>C|null|undefined),root?:Object3D|(()=>Object3D|null|undefined),
 * pick?:(event:SpatialEvent,raycaster:Raycaster,controller:C)=>import('../three/pointerDrag.js').DragHit|null|undefined,
 * onDraggingChange?:(active:boolean)=>void,onMove?:()=>void}} options
 * The controller accepts points in `root` coordinates, or world coordinates if
 * no root is supplied. A custom picker always returns a world-space hit.
 */
export function bindNeedleXRDrag({context, controller, root, pick, onDraggingChange, onMove}) {
    const {input} = context;
    const raycaster = new Raycaster(), worldPoint = new Vector3(), point = new Vector3();
    const normal = new Vector3(), inverse = new Matrix4();
    const getController = () => typeof controller === 'function' ? controller() : controller;
    const getRoot = () => typeof root === 'function' ? root() : root;
    /** @type {{pointerId:number,controller:C,root:Object3D|null|undefined,distance:number,session:XRSession|null|undefined}|null} */
    let drag = null;
    /** @type {number|null} */
    let frame = null;

    function cancel() {
        if (!drag) return;
        const {session, controller} = drag;
        drag = null;
        session?.removeEventListener('end', cancel);
        if (frame !== null) session?.cancelAnimationFrame(frame);
        frame = null;
        try { controller.endDrag(); }
        finally { onDraggingChange?.(false); }
    }

    /** @param {SpatialEvent} event */
    function down(event) {
        if (drag || !event.isSpatial || event.used || event.cancelled || event.button !== 0) return;
        const target = getController(), frameRoot = getRoot();
        if (!target) return;
        raycaster.ray.copy(event.ray);
        const hit = pick ? pick(event, raycaster, target) : pickDragBody(frameRoot, raycaster, target);
        if (!hit) return;
        point.copy(hit.point);
        normal.copy(raycaster.ray.direction);
        if (frameRoot) {
            frameRoot.worldToLocal(point);
            normal.transformDirection(inverse.copy(frameRoot.matrixWorld).invert());
        }
        if (!target.beginDrag(hit.path, point, {normal, jointPath:hit.jointPath, jointOnly:hit.jointOnly})) return;
        drag = {pointerId:event.pointerId, controller:target, root:frameRoot,
            distance:event.ray.origin.distanceTo(hit.point), session:context.xrSession};
        drag.session?.addEventListener('end', cancel);
        event.use();
        onDraggingChange?.(true);
    }

    function apply() {
        const active = drag;
        if (!active) return;
        if (getController() !== active.controller || getRoot() !== active.root) { cancel(); return; }
        point.copy(worldPoint);
        if (active.root) active.root.worldToLocal(point);
        const moved = active.controller.moveDrag(point);
        onMove?.();
        // Engine suppresses unchanged input samples. Give a bounded point solve
        // more headset frames while it is still approaching the held target.
        if (drag === active && moved && active.session && frame === null) {
            frame = active.session.requestAnimationFrame(() => { frame = null; apply(); });
        }
    }

    /** @param {SpatialEvent} event */
    function move(event) {
        if (!event.isSpatial || !drag || drag.pointerId !== event.pointerId) return;
        event.use();
        if (event.cancelled) { cancel(); return; }
        event.ray.at(drag.distance, worldPoint);
        apply();
    }

    /** @param {SpatialEvent} event */
    function up(event) {
        if (!event.isSpatial || drag?.pointerId !== event.pointerId) return;
        event.use();
        cancel();
    }

    input.addEventListener('pointerdown', down);
    input.addEventListener('pointermove', move);
    input.addEventListener('pointerup', up);
    return {
        get dragging() { return !!drag; },
        cancel,
        dispose() {
            input.removeEventListener('pointerdown', down);
            input.removeEventListener('pointermove', move);
            input.removeEventListener('pointerup', up);
            cancel();
        },
    };
}
