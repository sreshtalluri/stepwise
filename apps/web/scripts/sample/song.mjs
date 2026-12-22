// An original six-bar groove. Deterministic oscillators and filtered noise,
// no recordings. Let the short echoes and release tails cross the loop.
import { COUNT, COUNTS } from "./motion.mjs";
const rate=48000;
const hz=n=>440*2**((n-69)/12);
const wave=cycles=>Math.sin(Math.PI*2*cycles);
export function music() {
  const out=new Float32Array(Math.round(rate*COUNT*COUNTS));
  let seed=58435;
  const noise=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2147483648)-1;
  function sound(at,duration,fn) {
    const start=Math.round(at*rate*COUNT);
    for(let i=0;i<duration*rate;i++) {
      const t=i/rate;
      out[(start+i)%out.length]+=fn(t)*Math.min(1,t*2000,(duration-t)*120);
    }
  }
  function kick(at,level) {
    sound(at,.43,t=>level*(
      wave(51*t + 2.18*(1-Math.exp(-t*59)))*Math.exp(-t*10.8)
      +.24*noise()*Math.exp(-t*300)));
  }
  function snare(at) {
    sound(at,.185,t=>.38*wave(173*t+.45*(1-Math.exp(-t*102)))*Math.exp(-30*t));
    for(const d of [0,.013,.025]) {
      let a=0,b=0;
      sound(at+d,.24,t=>{
        a+=.38*(noise()-a);
        b+=.085*(a-b);
        return (a-b)*(d===.025?.59:.51)*Math.exp(-t*(d===.025?21:105));
      });
    }
  }
  function hat(at,level,damp) {
    let prev=0;
    sound(at,.42,t=>{
      const v=noise(),diff=v-prev;
      prev=v;
      return diff*level*Math.exp(-t*damp);
    });
  }
  function bass(at,note,beats) {
    const f=hz(note);
    sound(at,COUNT*beats,t=>{
      const p=t*f+.02*(1-Math.exp(-t*93));
      return (.33*wave(p)+.12*wave(2*p)+.09*wave(3*p)*Math.exp(-t*8)+.04*wave(5*p)*Math.exp(-t*25))
        * Math.exp(-t*3)*Math.min(1,250*t,36*(COUNT*beats-t));
    });
  }
  function keys(at,notes,len,level) {
    for(const [k,note] of notes.entries()) {
      const f=hz(note);
      sound(at+.004*k,len,t=>{
        const p=f*t;
        return level*(wave(p+.15*wave(2*p)*Math.exp(-16*t))+.3*wave(p*1.004)+.12*wave(p*4.01)*Math.exp(-15*t))
          *Math.min(1,144*t,11*(len-t))*Math.exp(-3*t);
      });
    }
  }
  const changes=[
    [38,[53,60,64,69]], [33,[55,60,64,67]],
    [34,[53,57,62,65]], [36,[55,58,62,67]],
    [38,[53,60,64,69]], [33,[52,55,61,67]],
  ];
  const lead=[[0,76],[.75,77],[1.5,81],[2.5,76],[3,74],[4.5,72],[5.75,69],[6.5,72],[7,69]];
  for(let bar=0;bar<changes.length;bar++) {
    const at=bar*4, [note,chord]=changes[bar];
    for(let i=0;i<4;i++) {
      const pos=at+i;
      kick(pos,i===0?.88:i===2?.74:.42);
      if(i%2)snare(pos+.012);
      hat(pos,.079,65);hat(pos+.515,.095,(i+1)%4?44:21);
      if(i===3 || (bar>=2 && i===1)) hat(pos+.785,.059,90);
    }
    if(bar%2===0) {
      hat(at,.12,5);
      kick(at+2.75,.52);
      for(const [x,n] of lead) {
        const m=n+(bar===2?-5:0)+(x===7 && bar===4?4:0);
        keys(at+x,[m],.31,.102);
        keys(at+x+.75,[m],.23,.023);
      }
    }
    for(const [x,n,len] of [[0,0,.65],[.765,12,.214],[1.52,7,.4],[2,0,.45],[2.76,12,.21],[3.5,7,.31],[3.785,12,.2]]) {
      bass(at+x,note+n,len);
    }
    keys(at,chord,.49,.078);
    keys(at+1.52,chord,.25,.067);
    keys(at+2.79,chord,.29,.056);
    if(bar%2)keys(at+3.5,chord,.193,.06);
  }
  return out.map(x=>Math.tanh(1.39*x)*.919);
}
