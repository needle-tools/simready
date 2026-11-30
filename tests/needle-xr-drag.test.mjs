import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BoxGeometry, Group, Mesh, MeshBasicMaterial, Ray, Vector3} from 'three';
import {bindNeedleXRDrag} from '../src/needle.js';

test('Needle spatial grabs follow the owned ray in root units and settle at a held target', () => {
    const root = new Group();
    root.position.x = 2;
    root.scale.setScalar(2);
    const geometry = new BoxGeometry(), material = new MeshBasicMaterial();
    const part = new Mesh(geometry, material), blocker = new Mesh(geometry, material);
    blocker.position.z = 2;
    root.add(part, blocker);
    root.updateMatrixWorld(true);
    const input = new EventTarget(), session = new EventTarget();
    const frames = new Map();
    let frameId = 0;
    session.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
    session.cancelAnimationFrame = id => frames.delete(id);
    const poses = [], lifecycle = [];
    let endCount = 0, active;
    const controller = active = {
        bodyForObject: object => object === part ? {data:{path:'/Part'}} : null,
        beginDrag(path, point, {normal}) {
            assert.equal(path, '/Part');
            assert.deepEqual(normal.toArray(), [0,0,-1]);
            poses.push(point.toArray());
            return true;
        },
        moveDrag(point) { poses.push(point.toArray()); return poses.length === 2; },
        endDrag() { endCount++; },
    };
    const drag = bindNeedleXRDrag({context:{input,xrSession:session}, root, controller:()=>active,
        onDraggingChange:value=>lifecycle.push(value)});
    function send(type, {id=1, origin=[2,0,8], isSpatial=true, ...flags}={}) {
        const event = Object.assign(new Event(type), {pointerId:id, isSpatial, button:0, used:false,
            ray:new Ray(new Vector3(...origin), new Vector3(0,0,-1)), use() { this.used = true; }, ...flags});
        input.dispatchEvent(event);
        return event.used;
    }
    try {
        assert.equal(send('pointerdown'), false, 'stationary foreground blocks the grab');
        blocker.visible = false;
        assert.equal(send('pointerdown', {isSpatial:false}), false);
        assert.equal(send('pointerdown'), true);
        assert.deepEqual(poses, [[0,0,.5]]);
        assert.equal(send('pointermove', {id:2}), false);
        assert.equal(send('pointermove', {origin:[3,0,7]}), true);
        assert.deepEqual(poses[1], [.5,0,0], 'translation along the ray is preserved');
        const [id, callback] = frames.entries().next().value;
        frames.delete(id);
        callback();
        assert.deepEqual(poses[2], poses[1], 'continues a bounded solve with a stationary pointer');
        assert.equal(frames.size, 0);
        assert.equal(send('pointerup', {id:2}), false);
        assert.equal(send('pointerup'), true);
        assert.equal(send('pointermove'), false);
        assert.equal(send('pointerdown'), true);
        session.dispatchEvent(new Event('end'));
        assert.equal(drag.dragging, false);
        assert.equal(send('pointerdown'), true);
        active = null;
        send('pointermove');
        assert.equal(drag.dragging, false);
        assert.equal(endCount, 3);
        assert.deepEqual(lifecycle, [true,false,true,false,true,false]);
        active = controller;
        drag.dispose();
        assert.equal(send('pointerdown'), false);
    } finally {
        drag.dispose();
        geometry.dispose();
        material.dispose();
    }
});
