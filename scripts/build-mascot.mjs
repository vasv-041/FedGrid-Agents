import fs from 'node:fs/promises';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// GLTFExporter uses the browser FileReader API for its final binary.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};

const source = await fs.readFile('public/assets/models/characters/casual-character.glb');
const model = await new GLTFLoader().parseAsync(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength), '');
const rig = model.scene;
const mixer = new T.AnimationMixer(rig);
mixer.clipAction(model.animations.find(({ name }) => name === 'Idle')).play();
mixer.update(0.08);
rig.updateMatrixWorld(true);
const parts = [];
rig.traverse((o) => { if (o.isSkinnedMesh) parts.push(o); });
const skeleton = parts[0].skeleton;
const joints = new Map(skeleton.bones.map((bone, i) => [bone.name, i]));
const rest = new Map();
const positions = new Map();
const headPivot = rig.getObjectByName('Head').getWorldPosition(new T.Vector3());
const p = new T.Vector3();
const lift = (y) => y + T.MathUtils.clamp(y / 0.56, 0, 1) * 0.165;
const headSize = 0.47;
const mapY = (y) => y > headPivot.y ? lift(headPivot.y) + (y - headPivot.y) * headSize : lift(y);
function measure(v, head = false) {
  if (head) {
    v.x = headPivot.x + (v.x - headPivot.x) * headSize;
    v.z = headPivot.z + (v.z - headPivot.z) * headSize;
    v.y = lift(headPivot.y) + (v.y - headPivot.y) * headSize;
  } else v.y = lift(v.y);
  return v;
}
const colors = {
  skin: '#efac84', cloth: '#ff8a00', hem: '#e47909', seam: '#bb5908', cargo: '#1f1f24',
  cargoPocket: '#32323a', ivory: '#f5f1e6', yellow: '#ffc24d', hair: '#3b2a1f',
  highlight: '#60402b', dark: '#1c1a20', iris: '#814427', brow: '#38251f',
  mouth: '#8a4839', rose: '#d38969',
};
const materials = Object.fromEntries(Object.entries(colors).map(([name, color]) => [
  name, new T.MeshStandardMaterial({ name, color, roughness: name === 'iris' ? 0.45 : 0.89 }),
]));
const output = new T.Group();
output.name = 'FedGrid mascot — development candidate';

function skinned(name, geometry, material, weights) {
  const indices = [];
  const influence = [];
  const pos = geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const entries = weights(p, i);
    for (let j = 0; j < 4; j++) {
      indices.push(entries[j]?.[0] ?? 0);
      influence.push(entries[j]?.[1] ?? 0);
    }
  }
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(influence, 4));
  const skin = new T.SkinnedMesh(geometry, materials[material]);
  skin.name = name;
  output.add(skin);
  return skin;
}

const one = (name) => () => [[joints.get(name), 1]];
function splitSource(part, type) {
  const geo = part.geometry;
  const points = Array.from({ length: geo.attributes.position.count }, (_, i) =>
    part.getVertexPosition(i, new T.Vector3()).applyMatrix4(part.matrixWorld));
  const indices = geo.index.array;
  const chosen = [];
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [indices[i], indices[i + 1], indices[i + 2]];
    const pointsOnTriangle = triangle.map((j) => points[j]);
    const head = pointsOnTriangle.every((v) => v.y > 1.11);
    const hand = pointsOnTriangle.every((v) => v.y < .61 && v.y > .34 && Math.abs(v.x - .05) > .205);
    const hair = pointsOnTriangle.every((v) => v.y > 1.27);
    if ((type === 'skin' && (head || hand)) || (type === 'hair' && hair)) chosen.push(...triangle);
  }

  const used = [...new Set(chosen)];
  const remap = new Map(used.map((original, i) => [original, i]));
  const mapped = used.map((i) => {
    const point = points[i];
    const result = measure(point.clone());
    if (point.y > 1.11) {
      return result.lerp(measure(point.clone(), true), T.MathUtils.smoothstep(point.y, 1.11, 1.28));
    }
    const wristX = .048 + Math.sign(point.x - .048) * .248;
    result.x = wristX + (result.x - wristX) * .72;
    result.y = .70 + (result.y - .70) * .72;
    result.z = -.081 + (result.z + .081) * .76;
    return result;
  });
  if (type === 'skin') {
    // Relax mesh faceting on the cheeks and jaw while retaining the nose and lip profile.
    const clusters = new Map();
    for (let i = 0; i < mapped.length; i++) {
      const key = mapped[i].toArray().map((v) => Math.round(v * 10000)).join(',');
      const bucket = clusters.get(key) ?? { vertices: [], neighbors: new Set() };
      bucket.vertices.push(i);
      clusters.set(key, bucket);
    }
    const lookup = new Map([...clusters.values()].flatMap((bucket) => bucket.vertices.map((i) => [i, bucket])));
    for (let i = 0; i < chosen.length; i += 3) {
      const tri = chosen.slice(i, i + 3).map((j) => lookup.get(remap.get(j)));
      tri.forEach((bucket) => tri.forEach((other) => { if (other !== bucket) bucket.neighbors.add(other); }));
    }
    for (let pass = 0; pass < 2; pass++) {
      const smooth = [...clusters.values()].map((bucket) => {
        const point = mapped[bucket.vertices[0]];
        if (!bucket.neighbors.size) return point.clone();
        const mean = new T.Vector3();
        bucket.neighbors.forEach((other) => mean.add(mapped[other.vertices[0]]));
        return point.clone().lerp(mean.divideScalar(bucket.neighbors.size), 0.30);
      });
      [...clusters.values()].forEach((bucket, i) => bucket.vertices.forEach((j) => mapped[j].copy(smooth[i])));
    }
  }
  const result = new T.BufferGeometry();
  result.setAttribute('position', new T.Float32BufferAttribute(mapped.flatMap((v) => v.toArray()), 3));
  result.setIndex(chosen.map((i) => remap.get(i)));
  result.computeVertexNormals();
  const sw = geo.attributes.skinWeight;
  const si = geo.attributes.skinIndex;
  const methods = ['getX', 'getY', 'getZ', 'getW'];
  const skinnedPart = skinned(type === 'skin' ? 'Sculpted face, neck and hands' : 'Layered fringe and crown', result, type, (_, i) => {
    const vertex = used[i];
    return methods.map((method) => [si[method](vertex), sw[method](vertex)]);
  });
  result.deleteAttribute('normal');
  skinnedPart.geometry = mergeVertices(result);
  skinnedPart.geometry.computeVertexNormals();
  return skinnedPart;
}

const facialSkin = splitSource(parts.find((mesh) => mesh.material.name === 'Skin'), 'skin');
splitSource(parts.find((mesh) => mesh.material.name === 'Hair'), 'hair');
for (const bone of skeleton.bones) {
  rest.set(bone.name, bone.position.clone());
  positions.set(bone.name, measure(bone.getWorldPosition(new T.Vector3())));
}
for (const bone of skeleton.bones) {
  bone.position.copy(bone.parent.worldToLocal(positions.get(bone.name).clone()));
  bone.updateWorldMatrix(false, true);
}
const offsets = new Map(skeleton.bones.map((bone) => [bone.name, bone.position.clone().sub(rest.get(bone.name))]));
parts.forEach((part) => part.removeFromParent());
output.add(rig);
output.updateMatrixWorld(true);
skeleton.calculateInverses();

const smoothMin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * .25;
};
function profile(y, rows) {
  for (let i = 1; i < rows.length; i++) {
    if (y <= rows[i][0]) {
      const t = T.MathUtils.clamp((y - rows[i - 1][0]) / (rows[i][0] - rows[i - 1][0]), 0, 1);
      return rows[i].slice(1).map((n, j) => T.MathUtils.lerp(rows[i - 1][j + 1], n, t));
    }
  }
  return rows.at(-1).slice(1);
}
function loft(x,y,z, rows, fold = 0) {
  const [cx, cz, w, d] = profile(y, rows);
  const a = Math.atan2((z-cz)/d,(x-cx)/w);
  const crease = Math.sin(a * 5 + y * 29) * Math.sin(y * 43 + a * 1.35) * fold;
  const radial = (Math.hypot((x-cx)/w,(z-cz)/d)-1)*Math.min(w,d) + crease;
  const cap = Math.max(rows[0][0]-y,y-rows.at(-1)[0]);
  return -smoothMin(-radial,-cap,.022);
}
function fieldMesh(name, material, bounds, fun, weights, resolution = 57) {
  const field = new MarchingCubes(resolution, materials[material], false, false, 85000);
  field.isolation = 0;
  const step = bounds.map(([lo,hi]) => (hi-lo)/resolution);
  for (let k=0;k<resolution;k++) for(let j=0;j<resolution;j++) for(let i=0;i<resolution;i++) {
    field.setCell(i,j,k,-fun(bounds[0][0]+i*step[0],bounds[1][0]+j*step[1],bounds[2][0]+k*step[2]));
  }
  field.update();
  const count = field.count * 3;
  const xyz = field.positionArray.slice(0,count);
  const nrm = field.normalArray.slice(0,count);
  const normal = new T.Vector3();
  for (let i=0;i<count;i+=3) {
    for (let j=0;j<3;j++) xyz[i+j]=T.MathUtils.lerp(...bounds[j],xyz[i+j]*.5+.5);
    normal.set(nrm[i]/step[0],nrm[i+1]/step[1],nrm[i+2]/step[2]).normalize().toArray(nrm,i);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(xyz,3));
  geo.setAttribute('normal',new T.BufferAttribute(nrm,3));
  return skinned(name,mergeVertices(geo),material,weights);
}
const torsoRows = [
  [.79,.048,-.093,.165,.112],[.82,.048,-.099,.19,.125],[.90,.048,-.104,.218,.15],
  [1.00,.048,-.106,.21,.151],[1.13,.048,-.105,.223,.148],[1.23,.048,-.096,.236,.128],
  [1.29,.048,-.09,.171,.106],[1.34,.048,-.089,.101,.085],
];
const armRows = [
  [.708,.293,-.081,.072,.066],[.746,.302,-.084,.099,.086],[.836,.292,-.094,.106,.094],
  [.946,.279,-.102,.105,.10],[1.07,.244,-.095,.105,.104],[1.19,.206,-.09,.103,.106],
  [1.275,.166,-.091,.086,.087],
];
function pair(a,b,t) { return [[joints.get(a),1-t],[joints.get(b),t]]; }
function torsoWeights(v) {
  return pair('Abdomen','Torso',T.MathUtils.smoothstep(v.y,.88,1.18));
}
function clothWeights(v) {
  const sx = Math.abs(v.x-.048);
  const side = v.x>.048 ? 'L':'R';
  const armMix = T.MathUtils.smoothstep(sx,.154,.264) * (1-T.MathUtils.smoothstep(v.y,1.265,1.34));
  const bend = T.MathUtils.smoothstep(v.y,.861,1.035);
  const torso = torsoWeights(v).map(([joint, weight]) => [joint, weight*(1-armMix)]);
  return [...torso,[joints.get('LowerArm'+side),armMix*(1-bend)],[joints.get('UpperArm'+side),armMix*bend]];
}
const hoodie = fieldMesh('Hoodie — continuous cloth shell','cloth',[[-.43,.53],[.675,1.38],[-.29,.09]],(x,y,z)=>{
  const trunk = loft(x,y,z,torsoRows,.0048);
  const mirroredX = Math.abs(x-.048)+.048;
  const sleeve = loft(mirroredX,y,z,armRows,.0068);
  return smoothMin(trunk,sleeve,.072);
},clothWeights,70);

fieldMesh('Hood — folded back collar','cloth',[[-.18,.28],[1.16,1.385],[-.34,.027]],(x,y,z)=>{
  const outer = loft(x,y,z,[[1.178,.048,-.222,.066,.042],[1.235,.048,-.19,.145,.105],[1.31,.048,-.16,.133,.12],[1.36,.048,-.138,.106,.091]],.0036);
  const opening = loft(x,y,z,[[1.285,.048,-.072,.08,.085],[1.37,.048,-.068,.124,.115],[1.41,.048,-.068,.13,.115]]);
  return Math.max(outer,-opening);
},torsoWeights,39);

const legRows = [
  [.07,.164,-.132,.059,.07],[.105,.165,-.129,.074,.085],[.21,.166,-.092,.093,.10],
  [.365,.162,-.045,.084,.097],[.445,.151,-.057,.085,.093],[.58,.143,-.09,.11,.114],
  [.686,.134,-.084,.119,.128],[.767,.129,-.087,.115,.108],[.800,.125,-.093,.108,.1],
];
function legWeights(v) {
  const side=v.x>.048?'L':'R';
  if (v.y>.69) return pair('UpperLeg'+side,'Hips',T.MathUtils.smoothstep(v.y,.69,.81));
  return pair('LowerLeg'+side,'UpperLeg'+side,T.MathUtils.smoothstep(v.y,.36,.53));
}
fieldMesh('Cargo trousers — weighted fabric shell','cargo',[[-.25,.35],[.048,.86],[-.25,.083]],(x,y,z)=>{
  const sx = Math.abs(x-.048)+.048;
  const legs = loft(sx,y,z,legRows,.005);
  const seat = loft(x,y,z,[[.70,.048,-.09,.14,.09],[.76,.048,-.09,.192,.108],[.8,.048,-.09,.163,.102]]);
  return smoothMin(legs,seat,.035);
},legWeights,65);

function mesh(name, geometry, mat, origin, weight, rotation) {
  if (rotation) geometry.rotateX(rotation[0]).rotateY(rotation[1]).rotateZ(rotation[2]);
  geometry.translate(...origin);
  return skinned(name,geometry,mat,weight);
}
function seam(name, points, radius, mat, weight) {
  const curve=new T.CatmullRomCurve3(points.map((v)=>new T.Vector3(...v)));
  return mesh(name,new T.TubeGeometry(curve,Math.max(12,points.length*5),radius,7,false),mat,[0,0,0],weight);
}
function rib(name, y, x, z, w, d, h, mat, weight) {
  const vertices=[], idx=[];
  const rings=72;
  for (let j=0;j<4;j++) for(let i=0;i<rings;i++) {
    const a=i/rings*Math.PI*2;
    const r=1+.017*Math.cos(a*24);
    const yOffset=[0,.13,.87,1][j]*h;
    const edge=j===0||j===3?.966:1;
    vertices.push(x+Math.cos(a)*w*r*edge,y+yOffset,z+Math.sin(a)*d*r*edge);
    if(j&&i<rings) {
      const c=j*rings+i, n=j*rings+(i+1)%rings;
      idx.push(c-rings,n-rings,c,c,n-rings,n);
    }
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));geo.setIndex(idx);geo.computeVertexNormals();
  return skinned(name,geo,materials[mat].name,weight);
}
rib('Ribbed bottom hem',.790,.048,-.092,.176,.118,.043,'hem',torsoWeights);
for(const sign of [-1,1]) {
  const side=sign>0?'L':'R';
  rib('Ribbed sleeve cuff '+side,.700,.048+sign*.248,-.081,.074,.068,.046,'hem',one('LowerArm'+side));
  const legX=.048+sign*.116;
  rib('Gathered cargo hem '+side,.074,legX,-.131,.063,.073,.037,'cargoPocket',one('LowerLeg'+side));
  mesh('Flap cargo pocket '+side,new RoundedBoxGeometry(.085,.14,.127,3,.018),'cargoPocket',
    [.048+sign*.183,.546,-.072],legWeights,[0,0,.06*sign]);
  mesh('Cargo pocket flap '+side,new RoundedBoxGeometry(.09,.043,.13,3,.012),'cargo',
    [.048+sign*.19,.615,-.072],legWeights);
  const foot=one('Foot'+side);
  mesh('Ivory sneaker sole '+side,new RoundedBoxGeometry(.142,.038,.277,4,.018),'ivory',[legX,.029,-.087],foot);
  mesh('Orange sneaker upper '+side,new RoundedBoxGeometry(.131,.103,.254,4,.040),'cloth',[legX,.091,-.092],foot);
  mesh('Ivory toe cap '+side,new RoundedBoxGeometry(.129,.052,.093,4,.024),'ivory',[legX,.069,.018],foot);
  for(let k=0;k<4;k++) seam('Lace '+side,[[legX-.036,.137,-.099+k*.017],[legX,.143,-.093+k*.017],[legX+.034,.137,-.085+k*.017]],.003,'ivory',foot);
  seam('Drawstring '+side,[[.048+sign*.056,1.281,.014],[.048+sign*.066,1.198,.038],[.048+sign*.074,1.113,.051],[.048+sign*.07,1.079,.053]],.005,'dark',torsoWeights);
  seam('Drawstring tip '+side,[[.048+sign*.07,1.084,.053],[.048+sign*.07,1.064,.054]],.006,'ivory',torsoWeights);
}
const pocketOutline=[[-.078,.85,.033],[-.104,.91,.025],[-.072,.977,.032],[.163,.977,.032],[.197,.91,.027],[.174,.85,.031],[-.078,.85,.033]];
const pkShape=new T.Shape();
pocketOutline.slice(0,-1).forEach(([x,y],i)=>i?pkShape.lineTo(x,y):pkShape.moveTo(x,y));
pkShape.closePath();
mesh('Kangaroo patch pocket',new T.ExtrudeGeometry(pkShape,{depth:.006,bevelEnabled:true,bevelThickness:.004,bevelSize:.006,bevelSegments:2}),'cloth',[0,0,.042],torsoWeights);
seam('Kangaroo pocket stitched edge',pocketOutline.map(([x,y,z])=>[x,y,z+.024]),.003,'seam',torsoWeights);

const back=one('Torso');
mesh('Fabric backpack main compartment',new RoundedBoxGeometry(.30,.37,.145,5,.042),'dark',[.048,1.105,-.309],back);
mesh('Fabric backpack outer pocket',new RoundedBoxGeometry(.254,.16,.066,4,.025),'cargoPocket',[.048,1.009,-.399],back);
seam('Orange backpack zipper',[[-.063,1.061,-.427],[-.039,1.080,-.436],[.15,1.080,-.436],[.165,1.061,-.428]],.004,'cloth',back);
for(const s of [-1,1]) seam('Padded backpack strap',[[.048+s*.097,1.225,-.344],[.048+s*.143,1.275,-.106],[.048+s*.147,1.19,.013],[.048+s*.16,.96,.009],[.048+s*.19,.95,-.23]],.018,'dark',back);
function disk(name, mat, origin, radius, shapeWeight, side = 0, thickness = .009) {
  return mesh(name,new T.CylinderGeometry(radius,radius,thickness,32),mat,origin,shapeWeight,side?[0,0,Math.PI/2]:[Math.PI/2,0,0]);
}
disk('Smiley badge','yellow',[.102,.995,-.438],.038,back);
for(const s of [-1,1]) disk('Smiley eye','dark',[.102+s*.012,1.005,-.444],.004,back);
seam('Smiley embroidered smile',[[.081,.992,-.445],[.09,.983,-.445],[.103,.981,-.445],[.115,.984,-.445],[.123,.992,-.445]],.0028,'dark',back);

const head=one('Head');
const h = measure(headPivot.clone(), true);
const headAt=(x,y,z)=>[h.x+x,h.y+y,h.z+z];
const star = new T.Shape();
for(let i=0;i<10;i++) {
  const a=Math.PI/2+i*Math.PI/5, r=i%2?.010:.024;
  const xy=[Math.cos(a)*r,Math.sin(a)*r];
  if(i===0) star.moveTo(...xy); else star.lineTo(...xy);
}
star.closePath();
const arc = Array.from({length:13},(_,i)=>{
  const a=i/12*Math.PI;
  return headAt(Math.cos(a)*.142,.123+Math.sin(a)*.165,-.014);
});
seam('Headphone ivory band',arc,.010,'ivory',head);
seam('Headphone orange band',arc.map(([x,y,z])=>[x,y+.003,z+.008]),.0065,'cloth',head);
for(const sign of [-1,1]) {
  disk('Headphone pad','dark',headAt(sign*.132,.117,-.017),.058,head,sign,.023);
  disk('Headphone ivory rim','ivory',headAt(sign*.148,.117,-.017),.056,head,sign,.015);
  disk('Orange earcup','cloth',headAt(sign*.157,.117,-.017),.047,head,sign,.009);
  mesh('Yellow earcup star',new T.ExtrudeGeometry(star,{depth:.002,bevelEnabled:false}),'yellow',headAt(sign*.163,.117,-.017),head,[0,sign*Math.PI/2,0]);
}

// Curved ribbon locks sweep into a braided, asymmetric bun.
function lock(name, points, widths, mat) {
  const spline=new T.CatmullRomCurve3(points.map((v)=>new T.Vector3(...v)));
  const xyz=[],index=[];
  const limit=16, segments=9;
  for(let i=0;i<=limit;i++) {
    const u=i/limit, c=spline.getPoint(u), tangent=spline.getTangent(u);
    const across=new T.Vector3(0,0,1).cross(tangent).normalize();
    const normal=tangent.clone().cross(across).normalize();
    const w=profile(u,widths)[0];
    for(let j=0;j<segments;j++){
      const a=j/segments*Math.PI*2;
      const v=c.clone().addScaledVector(across,Math.cos(a)*w).addScaledVector(normal,Math.sin(a)*w*.42);
      xyz.push(...v.toArray());
      if(i){const k=i*segments+j, l=i*segments+(j+1)%segments;index.push(k-segments,k,l-segments,k,l,l-segments);}
    }
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));geo.setIndex(index);geo.computeVertexNormals();
  skinned(name,geo,mat,head);
}
for(let i=0;i<10;i++) {
  const a=i*Math.PI/5;
  const cx=.021+Math.cos(a)*.057, cy=.270+Math.sin(a)*.045;
  lock('Layered bun lock '+i,[headAt(cx*.40,.216,-.103),headAt(cx*.8,cy+.024,-.162),headAt(cx,cy,-.175),headAt(cx*.48,cy-.032,-.156)],
    [[0,.008],[.32,.037],[.66,.031],[1,.0015]],i%4===0?'highlight':'hair');
}
for(const side of [-1,1]) {
  lock('Loose temple lock',[headAt(side*.098,.234,.03),headAt(side*.13,.15,.058),headAt(side*.127,.068,.053),headAt(side*.106,.027,.075)],
    [[0,.013],[.32,.021],[.68,.015],[1,.0015]],'hair');
}
for(let i=0;i<5;i++) {
  const x=-.094+i*.034;
  lock('Swept bang '+i,[headAt(x*.42,.267,.063),headAt(x-.022,.221,.103),headAt(x+.016,.18-Math.abs(x)*.2,.123),headAt(x+.024,.143-Math.abs(x)*.18,.118)],
    [[0,.009],[.34,.023],[.70,.015],[1,.001]],i%3===0?'highlight':'hair');
}

// Project flat color contours onto the existing sculpted facial surface.
const face = new T.Mesh(facialSkin.geometry,new T.MeshBasicMaterial({side:T.DoubleSide}));
face.updateMatrixWorld();
const ray=new T.Raycaster();
const lookingBack=new T.Vector3(0,0,-1);
function surface(x,y,depth=0) {
  ray.set(new T.Vector3(x,y,h.z+.5),lookingBack);
  const hits=ray.intersectObject(face);
  return [x,y,(hits[0]?.point.z ?? h.z+.12)+depth];
}
function patch(name, mat, x, y, rx, ry, depth, eyeLine) {
  const xyz=surface(x,y,depth),idx=[];
  for(let i=0;i<28;i++) {
    const t=i/28*Math.PI*2;
    xyz.push(...surface(x+Math.cos(t)*rx,y+Math.sin(t)*ry,depth));
    idx.push(0,i+1,(i+1)%28+1);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));geo.setIndex(idx);geo.computeVertexNormals();
  if (eyeLine !== undefined) {
    const verticalOffset = (factor) => new T.Float32BufferAttribute(
      xyz.map((coordinate, index) => index % 3 === 1 ? (coordinate - eyeLine) * factor : 0), 3);
    geo.morphTargetsRelative = true;
    geo.morphAttributes.position = [verticalOffset(-0.94), verticalOffset(0.24)];
    geo.morphAttributes.position[0].name = 'Blink';
    geo.morphAttributes.position[1].name = 'Surprise';
  }
  skinned(name,geo,mat,head);
}
for(const side of [-1,1]) {
  const x=h.x+side*.049, y=h.y+.109;
  patch('Upper lash silhouette','brow',x,y,.032,.025,.002,y);
  patch('Ivory eye','ivory',x,y-.003,.0275,.019,.0035,y);
  patch('Brown iris','iris',x+side*.001,y-.004,.015,.017,.005,y);
  patch('Pupil','dark',x+side*.001,y-.003,.007,.011,.006,y);
  patch('Eye highlight','ivory',x-.004,y+.005,.004,.0045,.007,y);
  seam('Soft eyebrow',[surface(x-.023,y+.036,.002),surface(x,y+.043,.003),surface(x+.023,y+.038,.002)],.0032,'brow',head);
  patch('Warm cheek','rose',x+side*.019,y-.040,.014,.005,.0012);
}
seam('Quiet smile',[surface(h.x-.018,h.y+.040,.003),surface(h.x,h.y+.035,.003),surface(h.x+.018,h.y+.041,.003)],.0031,'mouth',head);
face.material.dispose();

output.updateMatrixWorld(true);
output.children.filter((child)=>child.isSkinnedMesh).forEach((mesh)=>mesh.bind(skeleton,new T.Matrix4()));
const available = ['Idle','Walk','SitDown','StandUp','PickUp','Jump','RecieveHit','Victory'];
const clips = model.animations.filter(({name})=>available.includes(name)).map((clip)=>{
  const next=clip.clone();
  for (const track of next.tracks) {
    if (!track.name.endsWith('.position')) continue;
    const shift=offsets.get(track.name.slice(0,-9));
    if(!shift)continue;
    for(let i=0;i<track.values.length;i+=3){
      track.values[i]+=shift.x;
      track.values[i+1]+=shift.y;
      track.values[i+2]+=shift.z;
    }
  }
  return next;
});
output.userData = {
  credit:'Skeletal rig and sculpted skin derived from Quaternius Casual Female (CC0); garment, hair detailing and accessories authored for FedGrid.',
};
const glb=await new GLTFExporter().parseAsync(output,{binary:true,animations:clips,onlyVisible:true});
const filename='design-references/intro/review-assets/fedgrid-mascot.glb';
await fs.writeFile(filename,new Uint8Array(glb));
console.log(`Exported ${filename} (${Math.round(glb.byteLength / 1024)} KiB), ${clips.length} clips.`);
