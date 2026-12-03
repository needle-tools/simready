/** Simultaneously fit the contact and the closure frames in the independent coordinates.
 * `update` applies mimic relationships before measuring either residual. Trial poses
 * stay on the kinematic graph. Only a pose satisfying the linkage is sent to the visuals.
 * @param {{link:import('./kinematics-types.js').Link, point:import('three').Vector3Like,
 * normal?:import('three').Vector3Like, coordinates:Coordinate[], closures:JointRecord[],
 * scale:number,update:()=>void,feasible:()=>boolean,sync:()=>void}} options */
export function beginConstrainedPointDrag({ link, point, normal, coordinates, closures, scale, update, feasible, sync }: {
    link: import("./kinematics-types.js").Link;
    point: import("three").Vector3Like;
    normal?: import("three").Vector3Like;
    coordinates: Coordinate[];
    closures: JointRecord[];
    scale: number;
    update: () => void;
    feasible: () => boolean;
    sync: () => void;
}): (position: import("three").Vector3Like, rayDirection?: import("three").Vector3Like) => boolean;
export type JointRecord = import("./kinematics.js").JointRecord;
export type Coordinate = {
    record: JointRecord;
    dof: number;
    unit: number;
};
