import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Matrix4,Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createSimreadyExtension} from '../src/index.js';
import {registerSimreadyLoader,toGltfPhysicsSnapshot} from '../src/gltf.js';
import {createMechanism} from '../src/kinematics.js';

const identity=[0,0,0,1], zero=[0,0,0];
const body=(path,position=zero)=>({path,position,rotation:identity});
function joint(path,type,body0,body1,position0=zero,position1=zero,axis='X') {
    return {path,type,body0,body1,axis,position0,position1,rotation0:identity,rotation1:identity};
}
function table(scale=1,reversed=false) {
    const u=1/scale;
    const x=joint('/X','prismatic','','/Carriage',[2*u,0,0]);
    const y=joint('/Y','prismatic','/Carriage','/Slide',zero,zero,'Y');
    for(const edge of [x,y]) {
        if(reversed){
            [edge.body0,edge.body1]=[edge.body1,edge.body0];
            [edge.position0,edge.position1]=[edge.position1,edge.position0];
        }
        edge.limit={enabled:true,lower:reversed?-.5*u:0,upper:reversed?0:.5*u};
    }
    return {metersPerUnit:scale,kilogramsPerUnit:1,upAxis:'Y',scenes:[],materials:[],groups:[],shapes:[],
        bodies:[body('/Carriage',[2*u,0,0]),body('/Slide',[2*u,0,0]),body('/Tip',[2*u,0,u])],
        joints:[x,y,joint('/Mount','fixed','/Slide','/Tip',[0,0,u])]};
}
const close=(a,b,epsilon=1e-3)=>assert.ok(Math.abs(a-b)<epsilon,`expected ${a} close to ${b}`);
function sweep(mechanism,from,to) {
    for(let i=1;i<=20;i++)mechanism.moveDrag(from.clone().lerp(to,i/20));
}

test('screen-space dragging follows either jaw of a counter-rotating gripper and can reverse', async () => {
    const snapshot = table();
    snapshot.bodies = [];
    snapshot.joints = [];
    for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
        const arm = `/${side}Arm`, jaw = `/${side}Jaw`, frame = [0, sign, 0];
        const hinge = joint(`/${side}Hinge`, 'revolute', '', arm, zero, zero, 'Z');
        const counter = joint(`/${side}Counter`, 'revolute', arm, jaw, frame, zero, 'Z');
        hinge.limit = {enabled: true, lower: 0, upper: 60};
        counter.limit = {enabled: true, lower: -60, upper: 0};
        counter.mimic = {joint: '/LeftHinge', multiplier: -1, offset: 0};
        if (side === 'Right') hinge.mimic = {joint: '/LeftHinge', multiplier: 1, offset: 0};
        snapshot.bodies.push(body(arm), body(jaw, frame));
        snapshot.joints.push(hinge, counter);
    }

    const mechanism = await createMechanism({snapshot, dragMode: 'point'});
    try {
        for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
            for (const normal of [new Vector3(0, 0, 1), new Vector3(.3, .5, 1).normalize()]) {
                mechanism.reset();
                mechanism.play();
                const path = `/${side}Jaw`;
                const offset = new Vector3(0, sign * .2, 0);
                const start = new Vector3(0, sign, 0).add(offset);
                assert.equal(mechanism.beginDrag(path, start, {screenSpace: true, normal}), true);
                let pointer = start;
                for (const angle of [26, 6, 0]) {
                    const radians = angle * Math.PI / 180;
                    const expected = new Vector3(-sign * Math.sin(radians), sign * Math.cos(radians), 0).add(offset);
                    const target = expected.clone().sub(start).projectOnPlane(normal).add(start);
                    sweep(mechanism, pointer, target);
                    pointer = target;
                    for (const side of ['Left', 'Right']) {
                        close(mechanism.getJointValue(`/${side}Hinge`), angle);
                        close(mechanism.getJointValue(`/${side}Counter`), -angle);
                    }
                    const jaw = mechanism.bodies.get(path);
                    const actual = offset.clone().applyQuaternion(jaw.rotation).add(jaw.position);
                    assert.ok(actual.sub(expected).projectOnPlane(normal).length() < 1e-4);
                }
                mechanism.endDrag();
            }
        }
    } finally { mechanism.dispose(); }
});

for(const [scale,reversed] of [[1,false],[.001,true]]) {
    test(`point mode reaches a picked fixed tool in ${scale} m units, reversed ${reversed}`,async()=>{
        const snapshot=table(scale,reversed);
        const m=await createMechanism({snapshot,dragMode:'point'});
        try {
            assert.deepEqual(m.unsupported,[]);
            const unit=1/scale, sign=reversed?-1:1;
            const point=new Vector3(2.04,.02,1.1).multiplyScalar(unit);
            const target=point.clone().addScaledVector(new Vector3(.3,.4,0),unit);
            assert.equal(m.beginDrag('/Tip',point),false);
            m.play();
            assert.equal(m.beginDrag('/Tip',point),true);
            sweep(m,point,target);
            close(m.getJointValue('/X')*scale,.3*sign);
            close(m.getJointValue('/Y')*scale,.4*sign);
            const tip=m.bodies.get('/Tip').body.translation();
            close(tip.x*scale,2.3);close(tip.y*scale,.4);close(tip.z*scale,1);
            sweep(m,target,target.clone().addScaledVector(new Vector3(1,.5,0),unit));
            close(m.getJointValue('/X')*scale,.5*sign);
            close(m.getJointValue('/Y')*scale,.5*sign);
            m.endDrag();m.moveDrag(point);
            close(m.getJointValue('/X')*scale,.5*sign);
            m.reset();close(m.getJointValue('/X'),0);close(m.getJointValue('/Y'),0);
        }finally{m.dispose();}
    });
}

for (const coupled of [false, true]) {
    test(`perspective point drag keeps a tool on the pointer ray as depth changes (coupled ${coupled})`, async () => {
        const snapshot = table();
        snapshot.joints[1].axis = 'Z';
        if (coupled) snapshot.joints[1].mimic = {joint:'/X', multiplier:1.2, offset:0};
        const mechanism = await createMechanism({snapshot, dragMode:'point'});
        try {
            mechanism.play();
            const tool = mechanism.bodies.get('/Tip').body;
            const start = tool.translation().clone();
            const cameraPosition = new Vector3(1,-2,4);
            const normal = new Vector3(0,.5,-1).normalize();
            const ray = new Vector3();
            const planeDistance = normal.dot(start.clone().sub(cameraPosition));
            assert.ok(mechanism.beginDrag('/Tip', start, {normal, screenSpace:true}));
            const travel = new Vector3(.35,0,.42);
            for (let step = 1; step <= 40; step++) {
                const goal = start.clone().addScaledVector(travel, step/40);
                ray.copy(goal).sub(cameraPosition);
                const pointer = cameraPosition.clone().addScaledVector(ray, planeDistance / normal.dot(ray));
                mechanism.moveDrag(pointer, ray);
                assert.ok(tool.translation().distanceTo(goal) < .002, 'tool follows the ray at its new depth');
            }
            close(mechanism.getJointValue('/X'), travel.x);
            close(mechanism.getJointValue('/Y'), travel.z);
            mechanism.endDrag();
        } finally { mechanism.dispose(); }
    });
}

function robotArm() {
    const lengths = [.4, .4, .1], masses = [2, 1, .05];
    const bodies = [body('/Base'), body('/Elbow', [.4, 0, 0]), body('/Wrist', [.8, 0, 0])];
    const joints = bodies.map(({path}, i) => ({
        ...joint(path + 'Hinge', 'revolute', bodies[i - 1]?.path ?? '', path,
            i ? [lengths[i - 1], 0, 0] : zero, zero, 'Z'),
        limit: {enabled:true, lower:-90, upper:90},
    }));
    const shapes = bodies.map(({path}, i) => ({
        path:path + 'Shape', body:path, type:'cube', rotation:identity,
        position:[lengths[i] / 2, 0, 0], halfExtents:[lengths[i] / 2, .025, .025], mass:masses[i],
    }));
    return {...table(), bodies, joints, shapes};
}

test('a light wrist settles smoothly when the pointer pulls a robot arm beyond reach', async () => {
    const snapshot = robotArm(), {joints} = snapshot;
    const m = await createMechanism({snapshot, dragMode:'point'});
    try {
        m.play();
        assert.ok(m.setJointValue('/ElbowHinge', 3));
        const wrist = m.bodies.get('/Wrist');
        const contact = () => new Vector3(.1, .02, 0).applyMatrix4(new Matrix4().fromArray(wrist.link.matrixWorld));
        const start = contact(), outside = start.clone().add(new Vector3(0, 1.2, 0));
        assert.ok(m.beginDrag('/Wrist', start));
        const angles = () => joints.map(({path}) => m.getJointValue(path));
        let previous = angles(), settled;
        for (let i = 1; i <= 100; i++) {
            const pointer = start.clone().lerp(outside, Math.min(i / 60, 1));
            const distance = contact().distanceTo(pointer);
            m.moveDrag(pointer);
            assert.ok(contact().distanceTo(pointer) <= distance + 1e-5, 'the grabbed point moves toward the pointer');
            const next = angles();
            next.forEach((angle, index) => assert.ok(Math.abs(angle - previous[index]) < 8, 'joint visibly snapped'));
            if (i === 80) settled = next;
            previous = next;
        }
        assert.ok(contact().distanceTo(outside) < .8, 'the arm keeps reaching toward a distant pointer');
        previous.forEach((angle, index) => close(angle, settled[index], .5));
        sweep(m, outside, start);
        assert.ok(contact().distanceTo(start) < .002, 'the arm follows when the pointer returns within reach');
    } finally {
        m.dispose();
    }
});

test('the wrist keeps following a moving pointer outside the arm’s reach', async () => {
    const m = await createMechanism({snapshot:robotArm(), dragMode:'point'});
    try {
        m.play();
        const wrist = m.bodies.get('/Wrist');
        const contact = () => new Vector3(.1, .02, 0).applyMatrix4(new Matrix4().fromArray(wrist.link.matrixWorld));
        const start = contact(), axis = new Vector3(1, 0, 0);
        const center = new Vector3(.8, 0, -.2);
        const offset = new Vector3(1.3, .8, .6).applyAxisAngle(axis, Math.PI / 2);
        const outside = offset.clone().add(center);
        assert.ok(m.beginDrag('/Wrist', start));
        for (let i = 1; i <= 60; i++) m.moveDrag(start.clone().lerp(outside, i / 60));
        for (let i = 0; i < 60; i++) m.moveDrag(outside);
        let previous = contact(), frozen = 0, distanceTraveled = 0;
        for (let i = 1; i <= 125; i++) {
            const pointer = offset.clone().applyAxisAngle(axis, 1.95 * i / 125).add(center);
            const distance = previous.distanceTo(pointer);
            m.moveDrag(pointer);
            const next = contact(), movement = next.distanceTo(previous);
            distanceTraveled += movement;
            frozen = movement < .00005 ? frozen + 1 : 0;
            assert.ok(frozen < 5, 'the wrist follows as the pointer sweeps along the reach boundary');
            assert.ok(movement < .02 && next.distanceTo(pointer) <= distance + 1e-5, 'the wrist moves smoothly toward the pointer');
            previous = next;
        }
        assert.ok(distanceTraveled > .25, 'the moving pointer changes the pose');
    } finally {
        m.dispose();
    }
});

test('screen point dragging still follows a target that needs more than the wrist', async () => {
    const m = await createMechanism({snapshot: robotArm(), dragMode: 'point'});
    try {
        m.play();
        const wrist = m.bodies.get('/Wrist');
        const contact = () => new Vector3(.1, 0, 0).applyMatrix4(new Matrix4().fromArray(wrist.link.matrixWorld));
        const start = contact(), target = new Vector3(.68, .47, 0);
        assert.ok(m.beginDrag('/Wrist', start, {normal: new Vector3(0, 0, 1), screenSpace: true}));
        for (let i = 1; i <= 80; i++) m.moveDrag(start.clone().lerp(target, i / 80));
        assert.ok(contact().distanceTo(target) < .02, `the arm follows the drag to ${contact().toArray()}`);
    } finally { m.dispose(); }
});

test('default drag still poses the nearest joint on a serial mechanism',async()=>{
    const m=await createMechanism({snapshot:table()});
    try {
        m.play();const p=new Vector3(2,0,1);
        assert.equal(m.beginDrag('/Tip',p),true);
        m.moveDrag(new Vector3(2.3,.4,1));
        close(m.getJointValue('/X'),0);close(m.getJointValue('/Y'),.4);
    }finally{m.dispose();}
});

function headAndTorso() {
    return {
        metersPerUnit: 1, kilogramsPerUnit: 1, upAxis: 'Z',
        bodies: [
            body('/Pelvis'),
            {...body('/Torso', [0, 0, .1]), mass: 10, diagonalInertia: [.06, .05, .04]},
            {...body('/Neck', [-.02, 0, .48]), mass: .55, diagonalInertia: [.0003, .0003, .0002]},
            {...body('/Head', [-.02, 0, .52]), mass: .4, diagonalInertia: [.0018, .0016, .0013]},
        ],
        joints: [
            {...joint('/Waist', 'revolute', '/Pelvis', '/Torso', [0, 0, .1], zero, 'Z'),
                limit: {enabled: true, lower: -90, upper: 90}},
            {...joint('/Yaw', 'revolute', '/Torso', '/Neck', [-.02, 0, .38], zero, 'Z'),
                limit: {enabled: true, lower: -90, upper: 90}},
            {...joint('/Pitch', 'revolute', '/Neck', '/Head', [0, 0, .04], zero, 'Y'),
                limit: {enabled: true, lower: -18, upper: 23}},
        ],
    };
}

test('a screen drag turns the head without swinging the waist as the neck approaches its limit', async () => {
    const m = await createMechanism({snapshot: headAndTorso(), dragMode: 'point'});
    try {
        m.play();
        const head = m.bodies.get('/Head');
        const localHit = new Vector3(.09, 0, .06);
        const contact = () => localHit.clone().applyMatrix4(new Matrix4().fromArray(head.link.matrixWorld));
        const start = contact();
        const target = start.clone().add(new Vector3(0, .08, 0));
        assert.ok(m.beginDrag('/Head', start, {normal: new Vector3(-1, 0, 0), screenSpace: true}));
        sweep(m, start, target);
        close(contact().y, target.y, .002);
        close(contact().z, target.z, .002);
        assert.ok(contact().x < start.x - .035, 'the contact follows the head arc in depth');
        assert.ok(m.getJointValue('/Yaw') > 55 && m.getJointValue('/Yaw') < 75);
        const beyond = start.clone().add(new Vector3(0, .20, 0));
        sweep(m, target, beyond);
        assert.ok(m.getJointValue('/Yaw') > 85, 'the neck reaches the edge of its motion');
        assert.ok(Math.abs(m.getJointValue('/Waist')) < 18, 'the body does not swing to chase an unreachable point');

        const opposite = start.clone().add(new Vector3(0, -.08, 0));
        for (let i = 1; i <= 80; i++) m.moveDrag(beyond.clone().lerp(opposite, i / 80));
        assert.ok(Math.abs(contact().y - opposite.y) < .002,
            `returned to ${contact().toArray()} at yaw ${m.getJointValue('/Yaw')}, pitch ${m.getJointValue('/Pitch')}`);
        assert.ok(m.getJointValue('/Yaw') < -55, 'the neck follows the pointer back across');
        close(m.getJointValue('/Waist'), 0, 3);

        m.endDrag();
        const torso = m.bodies.get('/Torso');
        const torsoHit = new Vector3(.1, 0, .2).applyMatrix4(new Matrix4().fromArray(torso.link.matrixWorld));
        assert.ok(m.beginDrag('/Torso', torsoHit, {normal: new Vector3(-1, 0, 0), screenSpace: true}));
        sweep(m, torsoHit, torsoHit.clone().add(new Vector3(0, .06, 0)));
        assert.ok(Math.abs(m.getJointValue('/Waist')) > 20, 'dragging the torso still turns its waist');
    } finally { m.dispose(); }
});

test('a screen drag can turn a side-on torso by pulling the head past its neck limit', async () => {
    const m = await createMechanism({snapshot: headAndTorso(), dragMode: 'point'});
    try {
        m.play();
        assert.ok(m.setJointValue('/Waist', -89));
        assert.ok(m.setJointValue('/Yaw', 90));
        const head = m.bodies.get('/Head');
        const contact = () => new Vector3(.09, 0, .06).applyMatrix4(new Matrix4().fromArray(head.link.matrixWorld));
        const start = contact();
        assert.ok(m.beginDrag('/Head', start, {normal: new Vector3(-1, 0, 0), screenSpace: true}));
        const target = start.clone().add(new Vector3(0, .06, 0));
        let waist = -89;
        for (let i = 1; i <= 60; i++) {
            m.moveDrag(start.clone().lerp(target, i / 60));
            const next = m.getJointValue('/Waist');
            assert.ok(next >= waist - .1 && next - waist < 3, 'the torso follows without jumping');
            waist = next;
        }
        assert.ok(waist > -64, 'the waist shares the turn when the neck has no travel left');
        close(m.getJointValue('/Yaw'), 90, .1);
        close(contact().y, target.y, .015);

        const opposite = start.clone().add(new Vector3(0, -.04, 0));
        for (let i = 1; i <= 100; i++) m.moveDrag(target.clone().lerp(opposite, i / 100));
        assert.ok(m.getJointValue('/Yaw') < 68, 'the neck turns freely back through its range');
        close(m.getJointValue('/Waist'), -89, 3);
        close(contact().y, opposite.y, .002);
    } finally { m.dispose(); }
});

test('a screen drag on an off-center head contact favors neck yaw and reverses with the pointer', async () => {
    const m = await createMechanism({snapshot: headAndTorso(), dragMode: 'point'});
    try {
        m.play();
        const head = m.bodies.get('/Head');
        const start = new Vector3(.039, .05, .09).applyMatrix4(new Matrix4().fromArray(head.link.matrixWorld));
        assert.ok(m.beginDrag('/Head', start, {normal: new Vector3(-1, 0, 0), screenSpace: true}));
        const target = start.clone().add(new Vector3(0, .08, 0));
        for (let i = 1; i <= 60; i++) m.moveDrag(start.clone().lerp(target, i / 60));
        assert.ok(m.getJointValue('/Yaw') > 45);
        assert.ok(Math.abs(m.getJointValue('/Waist')) < 32, 'the neck takes most of the turn');

        const opposite = start.clone().add(new Vector3(0, -.05, 0));
        for (let i = 1; i <= 100; i++) m.moveDrag(target.clone().lerp(opposite, i / 100));
        assert.ok(m.getJointValue('/Yaw') < -40, 'the neck reverses rather than the torso taking over');
        close(m.getJointValue('/Waist'), 0, 4);
    } finally { m.dispose(); }
});

test('a spatial point drag with a view normal still follows motion in depth', async () => {
    const m = await createMechanism({snapshot: table(), dragMode: 'point'});
    try {
        m.play();
        const start = new Vector3(2, 0, 1);
        assert.ok(m.beginDrag('/Tip', start, {normal: new Vector3(1, 0, 0)}));
        sweep(m, start, new Vector3(2.3, .4, 1));
        close(m.getJointValue('/X'), .3);
        close(m.getJointValue('/Y'), .4);
    } finally { m.dispose(); }
});

test('a serial mimic follows its authored actuator in point mode',async()=>{
    const snapshot=table();
    snapshot.joints[1].mimic={joint:'/X',multiplier:2,offset:0};
    const m=await createMechanism({snapshot,dragMode:'point'});
    try {
        m.play();
        assert.equal(m.beginDrag('/Tip',new Vector3(2,0,1)),true);
        sweep(m,new Vector3(2,0,1),new Vector3(2.2,.4,1));
        close(m.getJointValue('/X'),.2);close(m.getJointValue('/Y'),.4);
    }finally{m.dispose();}
});

test('a coupled tool leaves the arm free for IK, FK, and explicit joint grabs', async () => {
    const snapshot = table();
    snapshot.bodies.push(body('/Jaw', [2, 0, 1]), body('/Follower', [2, 0, 1]));
    snapshot.joints.push(joint('/JawDrive', 'prismatic', '/Tip', '/Jaw'));
    snapshot.joints.push({
        ...joint('/JawFollower', 'prismatic', '/Tip', '/Follower'),
        mimic:{joint:'/JawDrive', multiplier:-1, offset:0},
    });
    const mechanism = await createMechanism({snapshot, dragMode:'point'});
    const start = new Vector3(2, 0, 1), target = new Vector3(2.3, .4, 1);
    try {
        mechanism.play();
        assert.ok(mechanism.beginDrag('/Tip', start));
        sweep(mechanism, start, target);
        close(mechanism.getJointValue('/X'), .3);
        close(mechanism.getJointValue('/Y'), .4);
        close(mechanism.getJointValue('/JawDrive'), 0);

        mechanism.reset();
        mechanism.play();
        assert.ok(mechanism.beginDrag('/Tip', start, {jointOnly:true}));
        sweep(mechanism, start, target);
        mechanism.endDrag();
        close(mechanism.getJointValue('/X'), 0);
        close(mechanism.getJointValue('/Y'), .4);

        assert.equal(mechanism.canDrag('/Tip', {jointPath:'/Mount'}), false);
        assert.equal(mechanism.beginDrag('/Tip', start, {jointPath:'/Mount'}), false);
        assert.ok(mechanism.canDrag('/Follower', {jointPath:'/JawFollower'}));
        assert.ok(mechanism.beginDrag('/Follower', start, {jointPath:'/JawFollower'}));
        mechanism.moveDrag(new Vector3(1.9, 0, 1));
        close(mechanism.getJointValue('/JawDrive'), .1);
        close(mechanism.getJointValue('/JawFollower'), -.1);
        close(mechanism.getJointValue('/X'), 0);
        close(mechanism.getJointValue('/Y'), .4);
    } finally { mechanism.dispose(); }
});

test('a zero-ratio mimic stays fixed while its tool follows the other joints', async () => {
    const snapshot = table();
    snapshot.joints[2] = {
        ...joint('/Mount', 'prismatic', '/Slide', '/Tip', [0,0,1]),
        mimic:{joint:'/X', multiplier:0, offset:0},
    };
    const mechanism = await createMechanism({snapshot, dragMode:'point'});
    try {
        mechanism.play();
        const start = new Vector3(2, 0, 1);
        assert.ok(mechanism.beginDrag('/Tip', start));
        sweep(mechanism, start, new Vector3(2.3, .4, 1));
        close(mechanism.getJointValue('/X'), .3);
        close(mechanism.getJointValue('/Y'), .4);
        close(mechanism.getJointValue('/Mount'), 0);
    } finally { mechanism.dispose(); }
});

test('glTF point dragging follows a picked location offset from a hinged tool body',async()=>{
    const snapshot=table();
    snapshot.joints[1]=joint('/Yaw','revolute','/Carriage','/Slide',zero,zero,'Z');
    const extension=createSimreadyExtension({snapshot:toGltfPhysicsSnapshot(snapshot),stageNode:0,
        bindings:[{node:1,path:'/Tip'}]});
    const asset={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],
        nodes:[{children:[1]},{translation:[2,0,1]}],extensionsUsed:['NEEDLE_simready'],
        extensions:{NEEDLE_simready:extension}};
    const gltf=await registerSimreadyLoader(new GLTFLoader()).parseAsync(JSON.stringify(asset),'');
    const runtime=gltf.userData.simready,m=await runtime.createMechanism({dragMode:'point'});
    try {
        m.play();
        const offset=new Vector3(.5,0,0), picked=new Vector3(2.5,0,1);
        const target=new Vector3(2.2+.5*Math.cos(Math.PI/6),.25,1);
        assert.equal(m.beginDrag('/Tip',picked),true);
        sweep(m,picked,target);
        const actual=runtime.bindings[0].object.localToWorld(offset.clone());
        assert.ok(actual.distanceTo(target)<.001,`reached ${actual.toArray()}, target ${target.toArray()}`);
        close(m.getJointValue('/Yaw'),30,.1);close(m.getJointValue('/X'),.2);
        m.pause();m.moveDrag(picked);close(m.getJointValue('/Yaw'),30,.1);
    }finally{m.dispose();}
});

test('a closed assembly follows the point in two axes while keeping its guide and the other assembly in place',async()=>{
    const snapshot=table();
    snapshot.joints.push(joint('/Guide','prismatic','/Carriage','/Slide',zero,zero,'Y'));
    snapshot.bodies.push(body('/OtherBase'),body('/OtherEnd'));
    snapshot.joints.push(joint('/OtherX','prismatic','','/OtherBase'),
        joint('/OtherY','prismatic','/OtherBase','/OtherEnd',zero,zero,'Y'));
    const m=await createMechanism({snapshot,dragMode:'point'});
    try {
        m.play();
        assert.equal(m.joints.get('/Guide').closure,true);
        const start=new Vector3(2,0,1);
        assert.equal(m.beginDrag('/Tip',start),true);
        sweep(m,start,new Vector3(2.2,.3,1));
        close(m.getJointValue('/X'),.2);close(m.getJointValue('/Y'),.3);
        close(m.getJointValue('/Guide'),.3);
        close(m.getJointValue('/OtherX'),0);close(m.getJointValue('/OtherY'),0);
        m.endDrag();
        assert.equal(m.beginDrag('/OtherEnd',new Vector3()),true);
        sweep(m,new Vector3(),new Vector3(.2,.25,0));
        close(m.getJointValue('/OtherX'),.2);close(m.getJointValue('/OtherY'),.25);
        close(m.getJointValue('/Guide'),.3);
    }finally{m.dispose();}
});

test('directly dragging a spherical tool clamps its swing without moving the slides',async()=>{
    const snapshot=table();
    const ball=snapshot.joints[2];
    ball.type='spherical';
    ball.limit={enabled:true,lower:20,upper:30};
    const m=await createMechanism({snapshot,dragMode:'point'});
    try {
        m.play();
        assert.equal(m.beginDrag('/Tip',new Vector3(2.5,0,1),{jointOnly:true}),true);
        m.moveDrag(new Vector3(2,.5,1));
        const body=m.bodies.get('/Tip');
        const direction=new Vector3(1,0,0).applyQuaternion(body.rotation);
        close(Math.acos(direction.x)*180/Math.PI,20);
        close(m.getJointValue('/X'),0);close(m.getJointValue('/Y'),0);
        assert.ok(m.adaptations.some(a=>a.target==='circular cone limit'));
    }finally{m.dispose();}
});

test('point IK uses the slides and a reversed spherical joint together', async () => {
    const snapshot = table();
    const ball = joint('/Swivel', 'spherical', '/Tip', '/Slide', zero, [0, 0, 1]);
    ball.limit = {enabled: true, lower: 20, upper: 20};
    snapshot.joints[2] = ball;
    const mechanism = await createMechanism({snapshot, dragMode: 'point'});
    try {
        mechanism.play();
        const offset = new Vector3(.5, 0, 0), start = new Vector3(2.5, 0, 1);
        const target = new Vector3(2.8, .64, 1);
        assert.ok(mechanism.beginDrag('/Tip', start, {normal: new Vector3(0, 0, 1), screenSpace: true}));
        sweep(mechanism, start, target);
        const tool = mechanism.bodies.get('/Tip');
        const direction = offset.clone().applyQuaternion(tool.rotation);
        const contact = direction.clone().add(tool.position);
        close(contact.x, target.x);
        close(contact.y, target.y);
        assert.ok(mechanism.getJointValue('/X') > .3);
        close(mechanism.getJointValue('/Y'), .5);
        assert.ok(direction.angleTo(offset) <= 20 * Math.PI / 180 + 1e-5);
    } finally { mechanism.dispose(); }
});

test('a small hand geared down from its driver follows a quick drag around the dial', async () => {
    // A watch: the hour hand turns at 1/12 of an unlimited time arbor, 10 mm long, in millimetres.
    const time = joint('/Time', 'revolute', '', '/Arbor', zero, zero, 'Z');
    const hand = joint('/HourHand', 'revolute', '', '/Hand', zero, zero, 'Z');
    hand.mimic = {joint: '/Time', multiplier: -1 / 12, offset: 0};
    const snapshot = {metersPerUnit: .001, kilogramsPerUnit: 1, upAxis: 'Y', scenes: [], materials: [], groups: [], shapes: [],
        bodies: [body('/Arbor'), body('/Hand')], joints: [time, hand]};
    const mechanism = await createMechanism({snapshot, dragMode: 'point'});
    try {
        mechanism.play();
        const point = degrees => new Vector3(10 * Math.cos(degrees * Math.PI / 180), 10 * Math.sin(degrees * Math.PI / 180), 0);
        assert.ok(mechanism.beginDrag('/Hand', point(0), {normal: new Vector3(0, 0, 1), screenSpace: true}));
        // Eight pointer events of 15° each, as a quick mouse drag delivers them.
        for (let step = 1; step <= 8; step++) mechanism.moveDrag(point(15 * step));
        mechanism.endDrag();
        close(mechanism.getJointValue('/HourHand'), 120, .5);
        close(mechanism.getJointValue('/Time'), -1440, 6);
    } finally { mechanism.dispose(); }
});
