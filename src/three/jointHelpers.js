// @ts-check
import {BufferGeometry,Float32BufferAttribute,Matrix4,Quaternion,Vector3} from 'three';
import {helperGeometry,disposeHelper} from './helperGeometry.js';

/** @typedef {Pick<import('../kinematics.js').JointRecord,'data'|'sign'|'dof'|'parent'|'child'|'angular'|'lower'|'upper'>} HelperJoint */
/** Joint axes, stops and angular limits in stage coordinates, from live poses. */
/** @param {{root:import('three').Object3D,metersPerUnit:number,joints:ReadonlyMap<string,HelperJoint>,bodies:import('../kinematics.js').MechanismBodies,getJointValue(path:string):number|null,isPlaying():boolean}} mechanism
 * @param {{visible?:(path:string,body:string)=>boolean,selected?:(path:string,body:string)=>boolean,radius?:number|((joint:HelperJoint)=>number)}} [options] `radius` is in mechanism units.
 * @returns {{objects:import('three').LineSegments<BufferGeometry,import('three').LineBasicMaterial>[],update():void,dispose():void}} */
export function createJointHelpers(mechanism,{visible=()=>true,selected=()=>false,radius:helperRadius}={}){
 /** @type {Array<{record:HelperJoint,radius:number,object:import('three').LineSegments<BufferGeometry,import('three').LineBasicMaterial>,markers:import('three').Points<BufferGeometry,import('three').PointsMaterial>}>} */
 const objects=[];
 const unit=new Vector3(1,1,1);
 const unitScale=mechanism.metersPerUnit||1;
 for(const record of mechanism.joints.values()){
  const requested=typeof helperRadius==='function'?helperRadius(record):helperRadius;
  const radius=typeof requested==='number'&&Number.isFinite(requested)&&requested>0?requested:.08/unitScale;
  const object=helperGeometry('joints',record.data.path,[],false,0x99cc33);
  object.material.opacity=1;
  object.material.depthTest=false;object.renderOrder=1000;object.matrixAutoUpdate=false;
  const markers=helperGeometry('joints',record.data.path,[],true,object.material.color);
  markers.material.depthTest=false;markers.material.size=7;markers.renderOrder=1001;object.add(markers);
  object.userData.simreadyInteractBody=record.child;object.userData.simreadyJointPath=record.data.path;
  mechanism.root.add(object);objects.push({record,radius,object,markers});
 }
 function update(){
  for(const{record,radius,object,markers}of objects){
   object.visible=selected(record.data.path,record.child)||(visible(record.data.path,record.child)&&mechanism.isPlaying());if(!object.visible)continue;
   const parent=record.parent?mechanism.bodies.get(record.parent)?.body:null;
   const state=[mechanism.getJointValue(record.data.path),...(parent?Object.values(parent.translation()):[]),...(parent?Object.values(parent.rotation()):[])].join(',');
   if(object.userData.jointState===state)continue;object.userData.jointState=state;
   const world=new Matrix4().compose(parent?new Vector3().copy(parent.translation()):new Vector3(),parent?new Quaternion().copy(parent.rotation()):new Quaternion(),unit);
   const end=record.sign<0?1:0;world.multiply(new Matrix4().compose(new Vector3(...record.data[end===0?'position0':'position1']??[0,0,0]),new Quaternion(...record.data[end===0?'rotation0':'rotation1']??[0,0,0,1]),unit));
   object.matrix.copy(world);object.matrixWorldNeedsUpdate=true;
   const axis=new Vector3(...(record.data.axis==='Y'?[0,1,0]:record.data.axis==='Z'?[0,0,1]:[1,0,0])).multiplyScalar(record.sign);
   const u=new Vector3().crossVectors(axis,Math.abs(axis.y)<.9?new Vector3(0,1,0):new Vector3(1,0,0)).normalize(),v=new Vector3().crossVectors(axis,u);
   /** @type {number[]} */
   const lines=[],dots=[];
   /** @param {Vector3} a @param {Vector3} b */
   const edge=(a,b)=>lines.push(...a,...b);
   /** @param {Vector3} p */
   const tick=p=>{edge(p.clone().addScaledVector(u,-radius*.13),p.clone().addScaledVector(u,radius*.13));edge(p.clone().addScaledVector(v,-radius*.13),p.clone().addScaledVector(v,radius*.13));};
   if(record.data.type==='spherical'){
    dots.push(0,0,0);
    for(const [a,b]of[[axis,u],[u,v],[v,axis]])for(let i=0;i<48;i++){
     const at=/** @param {number} t */t=>a.clone().multiplyScalar(Math.cos(t)*radius).addScaledVector(b,Math.sin(t)*radius);
     edge(at(i*Math.PI/24),at((i+1)*Math.PI/24));
    }
   }else if(record.dof===null){
    dots.push(0,0,0);
    for(const direction of[axis,u,v])edge(direction.clone().multiplyScalar(-radius*.2),direction.clone().multiplyScalar(radius*.2));
   }else if(record.angular){
    // Show one ring for continuous and multi-turn travel. Mark only physical stops.
    const start=Number.isFinite(record.lower)?record.lower:Number.isFinite(record.upper)?record.upper-360:0;
    const span=Math.min(360,record.upper-record.lower);
    /** @param {number} a */
    const at=a=>u.clone().multiplyScalar(Math.cos(a*Math.PI/180)*radius).addScaledVector(v,Math.sin(a*Math.PI/180)*radius);
    for(let i=0;i<48;i++)edge(at(start+span*i/48),at(start+span*(i+1)/48));
    for(const stop of [record.lower,record.upper])if(Number.isFinite(stop)){
     const p=at(stop);edge(new Vector3(),p);dots.push(...p);
    }
    const value=mechanism.getJointValue(record.data.path);if(value===null)continue;edge(new Vector3(),at(value));
    dots.push(...at(value));
    edge(axis.clone().multiplyScalar(-radius*.5),axis.clone().multiplyScalar(radius*.5));
   }else{
    const lower=Number.isFinite(record.lower)?record.lower:-radius,upper=Number.isFinite(record.upper)?record.upper:radius;
    const a=axis.clone().multiplyScalar(lower),b=axis.clone().multiplyScalar(upper);edge(a,b);tick(a);tick(b);
    edge(b,b.clone().addScaledVector(axis,-radius*.2).addScaledVector(u,radius*.12));edge(b,b.clone().addScaledVector(axis,-radius*.2).addScaledVector(u,-radius*.12));
    const value=mechanism.getJointValue(record.data.path);if(value===null)continue;
    const current=axis.clone().multiplyScalar(value);
    dots.push(...a,...b,...current);
    tick(current);edge(current.clone().addScaledVector(u,-radius*.25),current.clone().addScaledVector(u,radius*.25));
   }
   // Replace only when the pose/value changes, keeping idle interaction cheap.
   const key=lines.join(',');if(object.userData.geometryKey!==key){object.userData.geometryKey=key;const geometry=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(lines,3));object.geometry.dispose();object.geometry=geometry;}
   markers.geometry.dispose();markers.geometry=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(dots,3));
  }
 }
 update();return{objects:objects.map(item=>item.object),update,dispose(){for(const{object}of objects)disposeHelper(object);}};
}
