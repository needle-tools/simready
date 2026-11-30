/** @typedef {import('@needle-tools/engine').NEPointerEvent} SpatialEvent */
/** @typedef {import('three').Object3D} Object3D */
/** @typedef {import('../three/pointerDrag.js').PointerDragController} PointerDragController */
/**
 * Grab a SimReady body with a Needle Engine spatial pointer. The hit stays at
 * its original distance along that pointer's world-space ray as the ray moves.
 * @template {PointerDragController} C
 * @param {{context:Pick<import('@needle-tools/engine').Context,'input'|'xrSession'>,
 * controller:C|(()=>C|null|undefined),root?:Object3D|(()=>Object3D|null|undefined),
 * pick?:(event:SpatialEvent,raycaster:Raycaster,controller:C)=>{path:string,point:Vector3}|null|undefined,
 * onDraggingChange?:(active:boolean)=>void,onMove?:()=>void}} options
 * The controller accepts points in `root` coordinates, or world coordinates if
 * no root is supplied. A custom picker always returns a world-space hit.
 */
export function bindNeedleXRDrag<C extends PointerDragController>({ context, controller, root, pick, onDraggingChange, onMove }: {
    context: Pick<import("@needle-tools/engine").Context, "input" | "xrSession">;
    controller: C | (() => C | null | undefined);
    root?: Object3D | (() => Object3D | null | undefined);
    pick?: (event: SpatialEvent, raycaster: Raycaster, controller: C) => {
        path: string;
        point: Vector3;
    } | null | undefined;
    onDraggingChange?: (active: boolean) => void;
    onMove?: () => void;
}): {
    readonly dragging: boolean;
    cancel: () => void;
    dispose(): void;
};
export type SpatialEvent = import("@needle-tools/engine").NEPointerEvent;
export type Object3D = import("three").Object3D;
export type PointerDragController = import("../three/pointerDrag.js").PointerDragController;
import { Raycaster } from 'three';
import { Vector3 } from 'three';
