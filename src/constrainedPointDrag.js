// @ts-check
import {Matrix4, Vector3} from 'three';

/** @typedef {import('./kinematics.js').JointRecord} JointRecord */
/** @typedef {{record:JointRecord,dof:number,unit:number}} Coordinate */

/** A damped least-squares step from the current residual and sampled columns.
 * @param {Float64Array[]} columns @param {Float64Array} error @param {number} damping */
function leastSquares(columns, error, damping) {
    const n = columns.length;
    const lower = columns.map(() => new Float64Array(n));
    const step = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const column = columns[i];
        for (let j = 0; j <= i; j++) {
            let entry = i === j ? damping ** 2 : 0;
            for (let row = 0; row < error.length; row++) entry += column[row] * columns[j][row];
            for (let k = 0; k < j; k++) entry -= lower[i][k] * lower[j][k];
            lower[i][j] = i === j ? Math.sqrt(entry) : entry / lower[j][j];
        }
        for (let row = 0; row < error.length; row++) step[i] += column[row] * error[row];
        for (let j = 0; j < i; j++) step[i] -= lower[i][j] * step[j];
        step[i] /= lower[i][i];
    }
    for (let i = n - 1; i >= 0; i--) {
        for (let j = i + 1; j < n; j++) step[i] -= lower[j][i] * step[j];
        step[i] /= lower[i][i];
    }
    return step;
}

/** Simultaneously fit the contact and the closure frames in the independent coordinates.
 * `update` applies mimic relationships before measuring either residual. Trial poses
 * stay on the kinematic graph. Only a pose satisfying the linkage is sent to the visuals.
 * @param {{link:import('./kinematics-types.js').Link, point:import('three').Vector3Like,
 * normal?:import('three').Vector3Like, coordinates:Coordinate[], closures:JointRecord[],
 * scale:number,update:()=>void,feasible:()=>boolean,sync:()=>void}} options */
export function beginConstrainedPointDrag({link, point, normal, coordinates, closures, scale, update, feasible, sync}) {
    const matrix = new Matrix4(), contact = new Vector3(), target = new Vector3();
    const grab = new Vector3().copy(point).applyMatrix4(matrix.fromArray(link.matrixWorld).invert());
    const depth = normal && new Vector3();
    const translation = new Float64Array(3), rotation = new Float64Array(3);
    const n = coordinates.length, count = 3 + closures.length * 6;
    const values = () => Float64Array.from(coordinates, ({record, dof, unit}) => record.joint.getDoFValue(dof) * unit);
    /** @param {Float64Array} q @param {boolean} [closureOnly] */
    function residual(q, closureOnly = false) {
        for (const [i, {record, dof, unit}] of coordinates.entries()) record.joint.setDoFValue(dof, q[i] / unit);
        update();
        const result = new Float64Array(count);
        if (!closureOnly) {
            contact.copy(grab).applyMatrix4(matrix.fromArray(link.matrixWorld)).sub(target);
            if (depth) contact.projectOnPlane(depth);
            result.set([contact.x * scale, contact.y * scale, contact.z * scale]);
        }
        for (const [i, {joint}] of closures.entries()) {
            joint.getClosureError(translation, rotation);
            const start = 3 + 6 * i;
            // Measure position in metres and give angular closure error a length scale.
            // The final feasibility check still uses the mechanism's native tolerances.
            for (let axis = 0; axis < 3; axis++) {
                result[start + axis] = 16 * scale * translation[axis];
                result[start + 3 + axis] = 4 * rotation[axis];
            }
        }
        return result;
    }
    const cost = (/** @type {Float64Array} */ residual) => residual.reduce((sum, value) => sum + value * value, 0);
    const contactCost = (/** @type {Float64Array} */ r) => r[0] ** 2 + r[1] ** 2 + r[2] ** 2;

    /** @param {import('three').Vector3Like} position @param {import('three').Vector3Like} [rayDirection] */
    return function move(position, rayDirection) {
        if (![position.x, position.y, position.z].every(Number.isFinite)) return false;
        target.copy(position);
        if (depth && normal) depth.copy(rayDirection ?? normal).normalize();
        const previous = values();
        const lower = Float64Array.from(coordinates, ({record, dof, unit}, i) => Math.max(record.joint.minDoFLimit[dof] * unit, previous[i] - .1));
        const upper = Float64Array.from(coordinates, ({record, dof, unit}, i) => Math.min(record.joint.maxDoFLimit[dof] * unit, previous[i] + .1));
        /** @param {Float64Array} q */
        function projectClosure(q) {
            residual(q, true);
            for (let i = 0; i < 4 && !feasible(); i++) {
                const projected = improve(q, true);
                if (projected === q) return null;
                q = projected;
                residual(q, true);
            }
            return feasible() ? q : null;
        }
        /** @param {Float64Array} q @param {boolean} closureOnly */
        function improve(q, closureOnly) {
            const current = residual(q, closureOnly);
            const closeTrial = !closureOnly && closures.length > 0;
            const measure = closeTrial ? contactCost : cost;
            const before = measure(current);
            if (before < 1e-14) return q;
            const columns = [];
            for (let i = 0; i < n; i++) {
                const probe = q.slice();
                const low = Math.max(lower[i], q[i] - 1e-4), high = Math.min(upper[i], q[i] + 1e-4);
                if (high <= low) {
                    columns.push(new Float64Array(count));
                    continue;
                }
                probe[i] = low;
                const a = low === q[i] ? current : residual(probe, closureOnly);
                probe[i] = high;
                const b = high === q[i] ? current : residual(probe, closureOnly);
                columns.push(b.map((value, row) => (value - a[row]) / (high - low)));
            }
            const error = current.map(value => -value);
            let step = leastSquares(columns, error, closureOnly ? .001 : .025);
            // Recompute without coordinates whose proposed direction hits a limit.
            // Clamping alone can make the joint-space step head uphill.
            for (let locked = 0; locked < n; locked++) {
                const blocked = step.findIndex((value, i) =>
                    (value < 0 && q[i] <= lower[i] + 1e-9) || (value > 0 && q[i] >= upper[i] - 1e-9));
                if (blocked === -1) break;
                columns[blocked].fill(0);
                step = leastSquares(columns, error, closureOnly ? .001 : .025);
            }
            for (let weight = 1; weight >= 1 / 32; weight *= .5) {
                const trial = q.map((value, i) => Math.max(lower[i], Math.min(upper[i], value + step[i] * weight)));
                // Compare actual contact motion on the closed linkage. An open trial can
                // appear closer to the pointer while every pose along that step is worse.
                const candidate = closeTrial ? projectClosure(trial) : trial;
                if (candidate && measure(residual(candidate, closureOnly)) < before - 1e-14) return candidate;
            }
            return q;
        }
        const start = residual(previous);
        /** @type {Float64Array} */
        let next = previous;
        for (let i = 0; i < 6; i++) {
            const improved = improve(next, false);
            if (improved === next) break;
            next = improved;
        }
        const result = residual(next);
        if (next === previous || !feasible() || !(contactCost(result) < contactCost(start) - 1e-14)) {
            residual(previous);
            return false;
        }
        sync();
        return true;
    };
}
