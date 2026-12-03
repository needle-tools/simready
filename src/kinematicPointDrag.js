// @ts-check
import { Matrix4, Quaternion, Vector3 } from 'three';

/** @typedef {import('./kinematics.js').JointRecord} JointRecord */
/** @typedef {import('./kinematics-types.js').Frame} Frame */

/** @param {Frame} target @param {Frame} source @param {number} scale */
function copyFrame(target, source, scale) {
    const p = source.position, q = source.quaternion;
    target.setPosition(p[0] * scale, p[1] * scale, p[2] * scale);
    target.setQuaternion(q[0], q[1], q[2], q[3]);
}

/** @typedef {{masses:Map<string,import('./massProperties.js').BodyMassProperties>,kilograms:number,
 * jointAxis:(record:JointRecord)=>{pivot:Vector3,axis:Vector3}}} DragDynamics */


/** Moment of everything a joint carries about its degree of freedom, in SI units: kg·m² about a
 * hinge axis, kg along a slider.
 * @param {JointRecord} edge @param {Map<string,import('./kinematics.js').BodyRecord>} bodies
 * @param {Map<string,JointRecord>} parents @param {number} scale @param {DragDynamics} dynamics */
export function effectiveInertia(edge, bodies, parents, scale, dynamics) {
    const {pivot, axis} = dynamics.jointAxis(edge);
    let total = 0;
    for (const [path, item] of bodies) {
        let carried = path === edge.child;
        for (let up = parents.get(path); up && !carried; up = parents.get(up.parent)) carried = up === edge;
        const mass = carried && dynamics.masses.get(path);
        if (!mass) continue;
        const kilograms = mass.mass * dynamics.kilograms;
        if (!edge.angular) { total += kilograms; continue; }
        const rotation = item.rotation.clone().multiply(new Quaternion(...mass.principalAxes));
        const local = axis.clone().applyQuaternion(rotation.invert());
        const [x, y, z] = mass.diagonalInertia;
        const center = new Vector3(...mass.centerOfMass).applyQuaternion(item.rotation).add(item.position);
        const arm = center.sub(pivot).cross(axis).length() * scale;
        total += (x * local.x ** 2 + y * local.y ** 2 + z * local.z ** 2) * dynamics.kilograms * scale ** 2 + kilograms * arm ** 2;
    }
    return total;
}

/** A drive's force limit in SI units (N·m for hinges, N for sliders), or Infinity when it has none.
 * An acceleration drive's limit is an acceleration, so it scales with the inertia it moves.
 * @param {import('./index.js').PhysicsDrive} drive @param {boolean} angular @param {number} inertia
 * @param {number} scale @param {number} kilograms */
export function driveForceLimit(drive, angular, inertia, scale, kilograms) {
    const limit = drive.forceLimit;
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) return Infinity;
    return drive.acceleration ? limit * (angular ? Math.PI / 180 : scale) * inertia : limit * kilograms * scale ** (angular ? 2 : 1);
}

/** @param {Map<string,JointRecord>} parents @param {string} path */
export function chainTo(parents, path) {
    const chain = [];
    for (let edge = parents.get(path); edge; edge = parents.get(edge.parent)) chain.push(edge);
    return chain;
}

/** Build a position-only goal at the actual contact on an open serial chain.
 * The mechanism uses the constrained solve when a linkage affects this contact.
 * With `dynamics` and a solver that supports degree of freedom weights, lighter joints
 * move first. Authored drives act on the pose after release (see kinematics.js).
 * @param {import('./kinematics-types.js').KinematicsModule} core
 * @param {Map<string,import('./kinematics.js').BodyRecord>} bodies
 * @param {Map<string,JointRecord>} parents
 * @param {number} scale Metres per authored unit. @param {()=>void} sync @param {DragDynamics} [dynamics] */
export function pointDragFactory(core, bodies, parents, scale, sync, dynamics) {
    const {Link, Joint, Goal, Solver, DOF} = core;
    if (!Goal) throw new TypeError('Point dragging requires a kinematics module with Goal.');

    /** @param {string} path @param {import('three').Vector3Like} point
     * @param {import('three').Vector3Like} [normal] Camera-facing drag plane, if any. */
    return function begin(path, point, normal) {
        const chain = chainTo(parents, path);
        if (chain.filter(edge => edge.dof !== null && edge.lower < edge.upper).length < 2 ||
            chain.some(edge => edge.data.type === 'spherical')) return null;
        chain.reverse();

        // Work in metres, preserving corrected rest frames and signed traversal
        // coordinates from the live mechanism, including a reversed world attachment.
        const depth = normal && new Vector3().copy(normal);
        const screenSpace = !!depth && Number.isFinite(depth.lengthSq()) && depth.lengthSq() > 1e-12;
        // A 2D pointer controls the coordinates in the drag plane. Leave
        // depth free so joints can follow their arcs toward or away from it.
        const z = new Vector3(0, 0, 1);
        const viewDirection = screenSpace && depth ? depth.normalize() : z;
        const solverDirection = viewDirection.clone(), direction = new Vector3();
        const toSolver = new Quaternion().setFromUnitVectors(viewDirection, z);
        const root = new Link(), base = bodies.get(chain[0].parent);
        const basePosition = base?.position.clone() ?? new Vector3(), baseRotation = base?.rotation.clone() ?? new Quaternion();
        const p = new Vector3(), q = new Quaternion();
        function setSolverFrame() {
            p.copy(basePosition).applyQuaternion(toSolver).multiplyScalar(scale);
            q.copy(toSolver).multiply(baseRotation);
            root.setPosition(p.x, p.y, p.z);
            root.setQuaternion(q.x, q.y, q.z, q.w);
        }
        setSolverFrame();
        let parent = root;
        /** @type {{edge:JointRecord, live:JointRecord['joint'], joint:JointRecord['joint'],
         * dof:number, factor:number, axis:Vector3, min:number, max:number, initial:number}[]} */
        const drives = [];
        for (const edge of chain) {
            const joint = new Joint(), link = new Link(), body = bodies.get(edge.child);
            if (!body) return null;
            copyFrame(joint, edge.joint, scale);
            copyFrame(link, body.link, scale);
            const dof = edge.dof;
            if (dof !== null) {
                const factor = edge.angular ? 1 : scale;
                joint.setDoF(dof);
                joint.setMinLimit(dof, edge.joint.minDoFLimit[dof] * factor);
                joint.setMaxLimit(dof, edge.joint.maxDoFLimit[dof] * factor);
                joint.setDoFValue(dof, edge.joint.getDoFValue(dof) * factor);
                const axisIndex = dof === DOF.Y || dof === DOF.EY ? 1 : dof === DOF.Z || dof === DOF.EZ ? 2 : 0;
                drives.push({
                    edge, live:edge.joint, joint, dof, factor,
                    axis:new Vector3().setComponent(axisIndex, 1),
                    min:joint.minDoFLimit[dof], max:joint.maxDoFLimit[dof], initial:joint.getDoFValue(dof),
                });
            }
            parent.addChild(joint);
            joint.addChild(link);
            parent = link;
        }
        const grabbed = bodies.get(path);
        if (!grabbed) return null;
        const offset = new Vector3().copy(point)
            .applyMatrix4(new Matrix4().fromArray(grabbed.link.matrixWorld).invert()).multiplyScalar(scale);
        const mount = new Joint(), tip = new Link(), goal = new Goal();
        mount.setPosition(offset.x, offset.y, offset.z);
        parent.addChild(mount);
        mount.addChild(tip);
        goal.setGoalDoF(...(screenSpace ? [DOF.X, DOF.Y] : [DOF.X, DOF.Y, DOF.Z]));
        const startPoint = new Vector3().copy(point).applyQuaternion(toSolver).multiplyScalar(scale);
        goal.setPosition(startPoint.x, startPoint.y, startPoint.z);
        goal.makeClosure(tip);
        if (dynamics && drives.length && drives.every(({joint}) => joint.dofWeights instanceof Float32Array)) {
            const inertia = drives.map(({edge}) => effectiveInertia(edge, bodies, parents, scale, dynamics));
            const mean = inertia.reduce((sum, value) => sum + value, 0) / inertia.length;
            for (const [i, {joint, dof}] of drives.entries()) {
                if (joint.dofWeights && mean > 0 && inertia[i] > 0) joint.dofWeights[dof] = inertia[i] / mean;
            }
            if (screenSpace) {
                const movable = drives.filter(({min, max}) => min < max);
                const axes = movable.map(({edge}) => edge.angular ? dynamics.jointAxis(edge) : null);
                let overlap = 0;
                for (let i = 0; i + 1 < movable.length; i++) {
                    const base = axes[i], tip = axes[i + 1];
                    if (!base || !tip) continue;
                    const offset = tip.pivot.clone().sub(base.pivot);
                    const lateral = offset.clone().cross(base.axis).length();
                    const axial = Math.abs(offset.dot(base.axis));
                    const parallel = Math.abs(base.axis.dot(tip.axis));
                    const tolerance = .15 * axial + 1e-6 / scale;
                    const alignment = Math.max(0, (parallel - .99) / .01);
                    overlap = Math.max(overlap, alignment * Math.max(0, 1 - (lateral / tolerance) ** 2));
                }
                if (overlap > 0) {
                    // Nearly shared axes can trade rotation with little effect on
                    // the target. Charge an inertia-weighted cost for leaving the
                    // starting pose, in addition to the projected contact error.
                    const radius = Math.max(...axes.map(axis => axis ? axis.pivot.clone().sub(point).cross(axis.axis).length() * scale : 0));
                    const poseStiffness = overlap * .04 * radius ** 2;
                    for (const {edge, joint, dof, initial} of movable) {
                        if (!edge.angular || !joint.dofWeights || !joint.dofStiffness) continue;
                        joint.setRestPoseValue(dof, initial);
                        joint.dofStiffness[dof] = poseStiffness * joint.dofWeights[dof];
                    }
                }
            }
        }
        const solver = new Solver(root);
        solver.dampingFactor = 0.05;
        solver.divergeThreshold = 0;
        // A clamped residual is flat outside the clamp. Use the actual projected
        // pointer for screen drags so the contact error and pose cost stay in balance.
        solver.translationErrorClamp = Infinity;
        const reach = Math.max(0, ...chain.filter(edge => edge.angular && edge.dof !== null && edge.lower < edge.upper)
            .map(edge => new Vector3().setFromMatrixPosition(new Matrix4().fromArray(edge.joint.matrixWorld)).distanceTo(point)));
        const maxAngularStep = 0.1;
        const maxPull = reach > 0 ? .1 * reach * scale : Infinity;
        solver.maxIterations = 8;
        solver.translationConvergeThreshold = Math.min(0.00025, maxPull / 10);
        const contact = new Vector3(), target = new Vector3(), pointer = new Vector3(), matrix = new Matrix4();
        const previous = new Float64Array(drives.length);
        const pivot = new Vector3(), contactRadius = new Vector3(), targetRadius = new Vector3();
        const arm = new Vector3(), candidate = new Vector3(), cross = new Vector3();

        function getContact() {
            tip.updateMatrixWorld();
            return contact.setFromMatrixPosition(matrix.fromArray(tip.matrixWorld));
        }

        /** @param {Vector3} at */
        function pointerError(at) {
            return screenSpace
                ? (at.x - pointer.x) ** 2 + (at.y - pointer.y) ** 2
                : at.distanceToSquared(pointer);
        }
        /** @param {(typeof drives)[number]} drive @param {number} value */
        function poseCost({joint, dof, initial}, value) {
            return (joint.dofStiffness?.[dof] || 0) * (value - initial) ** 2;
        }
        /** @param {Vector3} at */
        function dragCost(at) {
            return drives.reduce((cost, drive) => cost + poseCost(drive, drive.joint.getDoFValue(drive.dof)), pointerError(at));
        }

        // A simultaneous least-squares step can become uphill once its outward
        // components are clipped at joint limits. At that point test feasible
        // motion along each joint's arc or slide and take the best improvement.
        function stepAlongJoint() {
            const start = getContact();
            const initialCost = dragCost(start);
            const currentPoseCost = initialCost - pointerError(start);
            let bestCost = initialCost;
            let best = null, value = 0;
            for (const drive of drives) {
                const {edge, joint, dof, axis, min, max, initial} = drive;
                if (min >= max) continue;
                joint.updateMatrixWorld();
                matrix.fromArray(joint.matrixWorld);
                direction.copy(axis).transformDirection(matrix);
                pivot.setFromMatrixPosition(matrix);
                const current = joint.getDoFValue(dof), step = edge.angular ? maxAngularStep : maxPull;
                const lower = Math.max(min - current, -step), upper = Math.min(max - current, step);
                let delta;
                if (edge.angular) {
                    arm.copy(start).sub(pivot);
                    let angle;
                    if (screenSpace) {
                        const tangent = cross.crossVectors(direction, arm);
                        tangent.z = 0;
                        const stiffness = joint.dofStiffness?.[dof] || 0;
                        const curvature = tangent.lengthSq() + stiffness;
                        const error = targetRadius.copy(pointer).sub(start);
                        angle = curvature > 0 ? (tangent.dot(error) - stiffness * (current - initial)) / curvature : 0;
                    } else {
                        contactRadius.copy(arm).projectOnPlane(direction);
                        targetRadius.copy(pointer).sub(pivot).projectOnPlane(direction);
                        angle = Math.atan2(direction.dot(cross.crossVectors(contactRadius, targetRadius)), contactRadius.dot(targetRadius));
                    }
                    delta = Math.max(lower, Math.min(upper, angle));
                    candidate.copy(arm).applyAxisAngle(direction, delta).add(pivot);
                } else {
                    if (screenSpace) direction.z = 0;
                    const lengthSquared = direction.lengthSq();
                    if (lengthSquared < 1e-12) continue;
                    const travel = targetRadius.copy(pointer).sub(start).dot(direction) / lengthSquared;
                    delta = Math.max(lower, Math.min(upper, travel));
                    candidate.copy(start).addScaledVector(direction, delta);
                }
                const fixedCost = currentPoseCost - poseCost(drive, current);
                let nextCost = pointerError(candidate) + fixedCost + poseCost(drive, current + delta);
                if (screenSpace && edge.angular) {
                    // A projected arc can have zero slope at the silhouette.
                    // Check the ends of the same bounded step against the same cost.
                    for (const boundary of [lower, upper]) {
                        candidate.copy(arm).applyAxisAngle(direction, boundary).add(pivot);
                        const cost = pointerError(candidate) + fixedCost + poseCost(drive, current + boundary);
                        if (cost < nextCost) {
                            delta = boundary;
                            nextCost = cost;
                        }
                    }
                }
                if (nextCost < bestCost) {
                    bestCost = nextCost;
                    best = drive;
                    value = current + delta;
                }
            }
            if (best) {
                const current = best.joint.getDoFValue(best.dof);
                best.joint.setDoFValue(best.dof, value);
                if (!(dragCost(getContact()) < initialCost)) best.joint.setDoFValue(best.dof, current);
            }
        }

        /** @param {import('three').Vector3Like} position @param {import('three').Vector3Like} [rayDirection] */
        const move = function move(position, rayDirection) {
            if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) return;
            if (screenSpace) {
                // Goal axes are expressed in solver coordinates. Align their
                // free axis with the current perspective ray before solving.
                direction.copy(rayDirection ?? viewDirection).normalize();
                if (!direction.equals(solverDirection)) {
                    solverDirection.copy(direction);
                    toSolver.setFromUnitVectors(solverDirection, z);
                    setSolverFrame();
                }
            }
            const start = getContact();
            pointer.copy(position).applyQuaternion(toSolver).multiplyScalar(scale);
            if (screenSpace) pointer.z = start.z;
            const previousCost = dragCost(start);
            const previousError = pointerError(start);
            target.copy(pointer).sub(start).clampLength(0, maxPull).add(start);
            const goalPoint = screenSpace ? pointer : target;
            goal.setPosition(goalPoint.x, goalPoint.y, goalPoint.z);
            // A small tip displacement can still admit a large joint rotation near a
            // singularity. Keep every solve in a joint-space box around the last pose.
            for (const [index, {edge, joint, dof, min, max}] of drives.entries()) {
                const value = previous[index] = joint.getDoFValue(dof);
                const step = edge.angular ? maxAngularStep : maxPull;
                joint.setMinLimit(dof, Math.max(min, value - step));
                joint.setMaxLimit(dof, Math.min(max, value + step));
            }
            try {
                solver.solve();
            } finally {
                for (const {joint, dof, min, max} of drives) {
                    joint.setMinLimit(dof, min);
                    joint.setMaxLimit(dof, max);
                }
            }
            if (drives.some(({joint, dof}) => !Number.isFinite(joint.getDoFValue(dof))) ||
                !(dragCost(getContact()) < previousCost)) {
                for (const [index, {joint, dof}] of drives.entries()) joint.setDoFValue(dof, previous[index]);
                if (previousError > (screenSpace ? solver.translationConvergeThreshold : maxPull) ** 2) stepAlongJoint();
            }
            let changed = false;
            for (const {joint, live, dof, factor} of drives) {
                const value = joint.getDoFValue(dof) / factor;
                if (Math.abs(live.getDoFValue(dof) - value) < 1e-8) continue;
                live.setDoFValue(dof, value);
                changed = true;
            }
            if (changed) sync();
            return changed;
        };
        return move;
    };
}
