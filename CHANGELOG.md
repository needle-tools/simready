# Changelog

## 0.2.0 – 2026-12-17 – Hold a pose and drag driven sliders

### Added

- Pose a robot arm or gripper and keep it there with `createMechanism({driveBehavior: 'hold-pose'})`. Dragging or calling `setJointValue()` sets the drive target until `reset()`. The default `'authored'` mode uses the asset's drive targets.

### Fixed

- Move a driven slider against a fixed base in simulation even when you grab it off-center.
- Keep closed linkages on their assembly branch during quick drags. Pull a steam engine through dead center and reverse direction without regrabbing.

## 2026-12-08 – Geared parts and PhysX joint couplings

### Changed

- Author USD mimic couplings with `PhysxMimicJointAPI`. `decodeUsdJointMetadata()` reads the reference joint, gearing and offset from the PhysX schema.

### Fixed

- Keep geared-down parts under the pointer during quick drags, including an hour hand that turns at 1/12 of its driver.

## 2026-12-03 – IK and FK for articulated mechanisms

### Added

- Switch between IK and FK on the same mechanism. Pass `jointOnly: true` to `beginDrag()` to move one joint, or pass `jointPath` to grab a specific joint directly.

### Changed

- Use the pointer ray for screen-space IK so the grabbed surface stays under the cursor as its depth changes.
- Solve spherical joints alongside hinges and sliders in point IK while respecting authored swing limits.
- Drag closed mechanisms from a picked point. The solver compares poses that satisfy the linkage before moving it toward the pointer.

## 2026-12-01 – Spatial grabs and authored springs

### Added

- Grab articulated parts with Needle Engine spatial pointers.

### Changed

- Let point drags move in depth. Turning a head or tool allows the upstream joints to move as the nearer joint reaches its limit.
- Engage authored position springs after posing a joint. Call `mechanism.update(dt)` to advance driven joints toward their authored targets within their drive force limits.

### Fixed

- Keep the pointer on its grab point when dragging coupled gripper jaws.

## 2026-11-30 – Joint helpers and Deno support

### Added

- Size joint helpers in mechanism units.

### Fixed

- Import mass properties helpers in Deno.
- Accept USD precision when validating the authored rest pose of a multi-turn mimic joint.

## 2026-11-25 – Mass-aware grabs and skinned assets

### Added

- Drag rigid parts of a skinned glTF through the SimReady pointer controls.
- Calculate mass, center of mass and principal inertia with `computeMassProperties(snapshot)`. The calculation follows USD precedence for authored values and collider geometry.

### Changed

- Prefer lighter joints during point dragging, based on the mass each joint carries. This behavior requires Needle's build of `closed-chain-ik`.
- Use the computed mass properties for Rapier interaction mode.
- Omit redundant defaults in SimReady glTF exports.

### Fixed

- Keep casters and other joint chains steady when you drag beyond their reach.
- Let a point grab continue moving along a joint limit.
- Keep an edge-on hinge turning as the pointer crosses its axis. `bindPointerDrag` supplies the drag-plane normal to `beginDrag(path, point, {normal})`.

## 2026-11-21 – Draggable surfaces and glTF interoperability

### Added

- Drag a point on an articulated surface in Three.js while the mechanism respects its joint constraints.
- Inspect the draggable part under an idle pointer with `bindPointerDrag({onHoverChange})` and query it with `canDrag(path)`. **Breaking change.** Hosts now set the cursor using `onHoverChange` and `onDraggingChange`.
- Load glTF assets with optional SimReady metadata without bundling the optional IK solver.

### Changed

- Write mesh collider references in the Khronos glTF physics draft format.
- Removed the glTF Transform adapter entry point from the runtime package.

### Fixed

- Load the base glTF scene when its optional SimReady metadata is incompatible.
- Preserve compound trigger membership when glTF nodes are reordered.
- Preserve authored full revolutions through joint manipulation, simulation and glTF export.

## 2026-11-16 – Concave collision geometry in motion

### Changed

- Use convex compounds for dynamic triangle meshes in Rapier to preserve concavity, collision settings and authored mass properties. Static surfaces still use triangle meshes. Snapshots and glTF exports retain the authored collider geometry.
- Store physics and semantic labels in the NEEDLE_simready runtime contract. The reader and writer validate them against the same schema.

### Fixed

- Cook convex-decomposition meshes consistently across local origins and coordinate scales while preserving size and mass frame.
- Recover invalid convex-decomposition faces from the original hull vertices to retain thin parts and cavities.
- Preserve two-point decomposition hulls as zero-thickness segments in compounds.
- Preserve world-to-world joints in snapshots without adding redundant constraints to the world's fixed body.

## 2026-11-15 – Spherical joints and precise collider data

### Added

- Pose spherical joints with quaternion controls and pointer dragging, including swing limits and reversed attachments.
- Preserve per-body gravity, damping and continuous collision detection settings in snapshots and both physics adapters.
- Preserve large glTF semantic arrays exactly in typed buffers.

### Fixed

- Preserve authored rest poses when joint frames disagree while enforcing joint limits. Visual-binding adaptations are reported separately, and strict frame validation remains available.
- Preserve valid hinges and sliders when a fixed attachment has inconsistent frames. Manipulation retains the attachment's authored rest offset.
- Preserve mechanical clearances in large SDF-source collision meshes without increasing the cooking grid for small parts.
- Improve contacts between thin decomposed collision meshes while preserving their geometry and mass.
- Damp sideways motion during pointer grabs and prevent cursor jumps from injecting velocity. Releasing a grab restores the body's damping and retains its momentum.
- Treat PhysX maximum-float joint break thresholds as unbounded during simulation and glTF unit conversion.
- Preserve glTF texture rotation and nonuniform scale in Three.js.

## 2026-11-06 – Multi-turn joints and USD export

### Added

- Encode and decode PhysX mimic couplings in USD. USD export also writes articulation topology and measured joint rest states.

### Fixed

- Keep multi-turn joint values continuous across the angle seam during posing, simulation and reset. Preserve authored hard stops.

## 2026-11-05 – SimReady glTF and Needle physics assets

### Added

- Specify NEEDLE_simready with JSON Schemas and renderable glTF and GLB examples. Export collision geometry, joint limits, drives and mimic couplings in glTF coordinates and SI units.
- Simulate mimic joints. The follower tracks the leader after each physics step.
- Pass joint break thresholds and spherical cone limits to backends that support them.

### Changed

- Create Needle Engine dynamics through `physics.createAsset`. SimReady supplies shapes, mass properties, joints, drives, articulations and filters. Use a Needle Engine version that exposes this API.
- Access Needle collider components by collider path and read asset body poses and velocities through their methods. Query backend support with `world.capabilities`.
- Use the same physics snapshots and playback controls in standalone Rapier and Needle Engine.

### Fixed

- Keep velocity-driven joints awake until their motors stop.

## 2026-11-04 – Articulated assets in shared physics worlds

### Added

- Use SimReady under the MIT License.
- Load SimReady glTF assets in Three.js and Needle Engine.
- Run Rapier simulation in browsers and Node.js. Load assets into independent worlds or share a host's world so they can interact with each other and the host's physics objects.
- Use the same joint controls and simulation with USD, glTF and code-created assets.
- Preserve units and independent instances when simulating assets loaded separately.
- Simulate concave collision meshes, including SDF-authored geometry, while preserving cavities and collider mass properties.
- Pause an asset while the rest of the world keeps moving. The asset retains its contacts and joints and resumes its saved motion.
- Show joint helpers and control motor targets without changing asset data.

### Fixed

- Keep articulated assemblies stable while preserving joint limits, drives and collision filtering.
- Preserve object and instance picking for fixed, kinematic and paused parts.
