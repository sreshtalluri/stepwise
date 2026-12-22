// Original model for the open lesson. Profiles run along local Y. Keep the
// clothing attached to the same joints for the film and every camera angle.
import * as T from "three";
import { V } from "./motion.mjs";

const skin = 0xa34e30, lip = 0x7b2c22, hair = 0x211621, ink = 0x2a1a20;
const pant = 0x20213e, pocket = 0x2a2d4c, seam = 0x343650;
const jacket = 0x116b69, hem = 0x114649, cream = 0xfff6dc, yellow = 0xffad2d, gold = 0xfcac25;
const paints = new Map();
function part(parent, geometry, color, x, y, z, id = "") {
  if (!paints.has(color)) paints.set(color, new T.MeshStandardMaterial({
    color, roughness: color === gold ? .3 : .82, metalness: color === gold ? .35 : 0,
  }));
  const m = new T.Mesh(geometry, paints.get(color));
  m.position.set(x,y,z);
  m.name = id;
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
function ball(b, c,x,y,z,rx,ry,rz, n=12) {
  const g = new T.SphereGeometry(1,n,Math.max(5,Math.round(n*.65)));
  g.scale(rx,ry,rz);
  return part(b,g,c,x,y,z);
}
function profile(b,c,x,y,z,rows,depth=1,angle=0) {
  const points = rows.map(([a,r])=>new T.Vector2(r,a));
  const geom = new T.LatheGeometry(points,18);
  geom.scale(1,1,depth);
  const obj = part(b,geom,c,x,y,z);
  obj.rotation.z = angle;
  return obj;
}
function line(b,c,r,...points) {
  const path = new T.CatmullRomCurve3(points.map(p => V(...p)));
  return part(b,new T.TubeGeometry(path, Math.max(5, points.length*2),r,6,false),c,0,0,0);
}
function ring(b,c,x,y,z,r,w) {
  return part(b,new T.TorusGeometry(r,w,6,20),c,x,y,z);
}
function head(b) {
  ball(b,skin,0,.05,.022,.126,.146,.128,26);
  ball(b,hair,0,.089,-.02,.157,.162,.14,22);
  ball(b,hair,0,.268,-.066,.159,.129,.138,20);
  // Clusters around a swept puff with staggered curls.
  for (let i=0; i<13; i++) {
    const a = i*2*Math.PI/13, c = Math.cos(a), s = Math.sin(a);
    const radius = .057+.018*Math.cos(5*a);
    ball(b,i%3 ? hair : 0x291b27,.111*c,.28+.04*Math.sin(a*3),-.074+.088*s,radius,radius*1.13,radius,10);
    ball(b,hair,.102*c,.356-.012*Math.cos(4*a),-.063+.062*s,.055,.045,.051,10);
    ball(b,hair,.112*c,.157+.019*Math.cos(2*a),-.013+.094*s,.044,.061,.044,10);
  }
  profile(b,yellow,0,.124,-.003,[[-.009,.15],[0,.158],[.033,.153],[.04,.143]],.96,-.065);
  line(b,cream,.004,[-.114,.146,.098],[-.066,.144,.133],[0,.140,.147],[.066,.135,.133],[.11,.13,.1]);
  for (const s of [-1,1]) {
    ball(b,skin,.123*s,.032,0,.027,.037,.025);
    ring(b,gold,.14*s,-.008,.007,.032,.006).rotation.y = .57*s;
    ball(b,gold,.136*s,.022,.012,.01,.011,.01);
    const eye = ball(b,ink,.049*s,.04,.139,.011,.017,.006);
    eye.rotation.y = s*.43;
    eye.name = "eye";
    ball(b,cream,.049*s-.002,.047,.145,.0037,.0034,.0032,8).name="eye";
    line(b,hair,.006,[.024*s,.076,.147],[.047*s,.083,.139],[.076*s,.076,.12]);
    ball(b,0xc65b37,.079*s,.008,.116,.022,.011,.004).rotation.y = s*.69;
  }
  ball(b,skin,0,.017,.147,.016,.011,.013);
  line(b,lip,.0058,[-.032,-.012,.134],[-.012,-.025,.134],[.014,-.024,.134],[.032,-.011,.134]);
  line(b,cream,.0038,[-.024,-.014,.136],[0,-.018,.138],[.023,-.013,.136]);
}
function sneaker(b,s) {
  // Large soft-edged sole, heel counter, two-tone upper, tongue and laces.
  for (const [h,r,c] of [[-.076,.024,0xbf4f1d],[-.057,.025,cream],[-.031,.038,0xf7e9d0]]) {
    const m = ball(b,c,0,h,.072,.082,r,.176,18);
    for (let i=0; i<m.geometry.attributes.position.count; i++) {
      const a=m.geometry.attributes.position;
      a.setX(i,Math.sign(a.getX(i)) * .082 * Math.pow(Math.abs(a.getX(i))/.082,.57));
      a.setY(i,Math.sign(a.getY(i)) * r * Math.pow(Math.abs(a.getY(i))/r,.55));
    }
    m.geometry.computeVertexNormals();
    // Unused UV seam vertices at a pole have no faces after reshaping.
    const normals=m.geometry.attributes.normal;
    for (let i=0;i<normals.count;i++) {
      if (V().fromBufferAttribute(normals,i).lengthSq()===0)
        normals.setXYZ(i,0,Math.sign(m.geometry.attributes.position.getY(i)),0);
    }
  }
  ball(b,cream,0,.012,.021,.075,.075,.122,16);
  ball(b,yellow,0,.005,-.051,.074,.06,.047);
  ball(b,cream,0,.035,.056,.062,.063,.063);
  line(b,jacket,.012,[s*.07,-.012,-.046],[s*.082,-.023,.043],[s*.071,-.014,.144]);
  for(let i=0;i<3;i++) line(b,0xffffff,.006,[-.041,.063-i*.015,.085+i*.019],
      [0,.078-i*.019,.102+i*.019],[.041,.063-i*.015,.085+i*.019]);
}
function pants(hip,knee,s) {
  ball(hip,pant,0,-.024,0,.103,.123,.126);
  profile(hip,pant,0,0,0,[[-.47,.047],[-.44,.09],[-.396,.109],[-.362,.1],[-.19,.12],[-.08,.121],[-.015,.105],[.028,.057]],1.07);
  profile(hip,pocket,.041*s,-.264,.055,[[-.093,.051],[-.083,.077],[.076,.083],[.088,.068]],.7);
  profile(hip,seam,.043*s,-.21,.057,[[-.017,.084],[.02,.086],[.026,.073]],.75);
  line(hip,seam,.006,[s*.106,-.07,.02],[s*.12,-.174,.027],[s*.107,-.39,.014]);
  ball(knee,pant,0,-.008,0,.103,.109,.109);
  profile(knee,pant,0,0,0,[[-.438,.063],[-.40,.1],[-.38,.115],[-.351,.104],[-.312,.114],[-.17,.12],[-.046,.101],[.018,.084]],1.065);
  line(knee,seam,.005,[s*.097,0,.031],[s*.118,-.21,.03],[s*.104,-.36,.019]);
  profile(knee,pocket,0,-.415,0,[[-.044,.086],[-.037,.101],[.008,.106],[.02,.093]],1.12);
}
function arm(sh,elbow,wrist,s) {
  const angle = -s*Math.PI/2;
  ball(sh,jacket,0,0,0,.093,.096,.105,16);
  profile(sh,jacket,0,0,0,[[-.038,.066],[.03,.094],[.11,.089],[.21,.083],[.255,.092],[.30,.064]],1.02,angle);
  profile(sh,cream,0,0,0,[[.107,.09],[.143,.091],[.147,.086]],1.02,angle);
  profile(sh,yellow,0,0,0,[[.151,.086],[.165,.088],[.168,.086]],1.02,angle);
  ball(elbow,jacket,0,0,0,.077,.082,.078);
  profile(elbow,jacket,0,0,0,[[-.018,.06],[.066,.082],[.122,.069],[.161,.076],[.178,.066],[.193,.07],[.213,.054]],1.01,angle);
  profile(elbow,hem,0,0,0,[[.202,.055],[.24,.052],[.246,.035]],1,angle);
  ball(elbow,skin,.25*s,0,0,.05,.031,.034);
  ball(wrist,skin,.05*s,0,0,.062,.042,.034,14);
  ball(wrist,skin,.041*s,.032,.016,.036,.017,.02).rotation.z = s*.52;
  for(let i=0;i<4;i++) ball(wrist,skin,(.084-.002*i)*s,.022-.016*i,0,.032-.003*Math.abs(i-1),.013,.019,8);
}
export function dress({ names:n }) {
  head(n.head);
  profile(n.neck,skin,0,0,0,[[-.074,.086],[0,.067],[.055,.054],[.142,.057]]);
  ball(n.pelvis,pant,0,-.04,0,.193,.13,.135,20);
  profile(n.pelvis,pocket,0,0,0,[[-.055,.19],[-.018,.198],[.026,.185],[.039,.182]],.755);
  profile(n.pelvis,cream,0,0,0,[[.023,.179],[.03,.191],[.057,.191],[.084,.171],[.098,.14]],.77);
  profile(n.pelvis,hem,0,0,0,[[.049,.189],[.057,.194],[.066,.187]],.775);
  profile(n.spine1,cream,0,0,0,[[-.126,.134],[-.042,.152],[.099,.152],[.168,.17]],.77);
  profile(n.spine2,yellow,0,0,.005,[[-.127,.144],[-.062,.159],[.138,.179],[.226,.158],[.263,.07]],.749);
  profile(n.spine3,jacket,0,.056,-.035,[[-.188,.154],[-.095,.186],[.018,.223],[.079,.198],[.139,.078]],.58);
  profile(n.spine3,hem,0,.12,0,[[-.006,.111],[.059,.103],[.067,.087]],.95);
  ring(n.spine3,cream,0,.057,.137,.034,.006);
  ball(n.spine3,cream,0,.057,.137,.012,.012,.009);
  for(const [s,key] of [[1,"left_"],[-1,"right_"]]) {
    const j = k => n[key+k];
    pants(j("hip"),j("knee"),s);
    sneaker(j("ankle"),s);
    arm(j("shoulder"),j("elbow"),j("wrist"),s);
    ball(j("collar"),jacket,s*.067,0,0,.117,.081,.1);
    const b=n.spine3;
    profile(b,jacket,s*.125,0,.007,[[-.201,.059],[-.175,.093],[-.146,.097],[-.072,.086],[.044,.094],[.1,.102],[.138,.072]],1.423,s*-.04);
    profile(b,hem,s*.118,-.19,.007,[[-.025,.079],[.008,.089],[.014,.072]],1.38);
    line(b,cream,.011,[s*.046,-.195,.117],[s*.049,-.109,.123],[s*.057,-.042,.131],[s*.06,.041,.135],[s*.056,.143,.109]);
    ball(b,gold,s*.058,-.16,.129,.011,.025,.009);
    ball(b,jacket,s*.107,.132,.047,.064,.059,.091).rotation.z = s*.58;
  }
}
