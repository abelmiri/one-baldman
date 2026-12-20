import { fountainShader } from './Fountain'
import * as THREE from 'three'
import { breathShader, type BreathField } from '../effects/BlowEffect'
import { waterWeatherShader, waterWeatherUniforms, type WaterWeather } from './WaterWeather'

export const WATER_WIND_GAIN = 3

const HEIGHT = /* glsl */ `
uniform highp sampler2D seaHeights;
uniform vec2 heightOrigin, heightDimensions, sampleOffset;
uniform vec4 waterPatch;
uniform float voxel;
float waveHeight(vec2 local) {
  vec2 samplePoint=local+sampleOffset;
  vec2 edge=max(abs(local),abs(samplePoint))/waterPatch.zw;
  float blend=1.-smoothstep(.61,.96,max(edge.x,edge.y));
  vec2 uv=((samplePoint-heightOrigin)/voxel+.5)/heightDimensions;
  return (texture(seaHeights,uv).r*255.-127.)*.01*blend;
}
`

const NEAR_VERTEX =
  HEIGHT +
  /* glsl */ `
uniform float depth;
void main() {
  vec3 p=position;
  // A signed height allows unobstructed troughs below nominal sea level.
  displacement=waveHeight(p.xz);
  p.y=depth+displacement;
  vec4 w=modelMatrix*vec4(p,1.);
  world=w.xyz;
  gl_Position=projectionMatrix*viewMatrix*w;
}
`

const FAR_VERTEX = /* glsl */ `
void main(){
  vec4 w=modelMatrix*vec4(position,1.);
  displacement=0.;
  world=w.xyz;
  gl_Position=projectionMatrix*viewMatrix*w;
}
`

const SEA_FRAGMENT = /* glsl */ `
${breathShader}
${waterWeatherShader}
${fountainShader}
#ifndef SEA_NEAR
uniform vec4 waterPatch;
uniform bool replaceSeaPatch;
#endif
uniform float time, night;
void main(){
  vec2 p=world.xz;
  #ifndef SEA_NEAR
    if(replaceSeaPatch && all(lessThan(abs(p-waterPatch.xy),waterPatch.zw-.16))) discard;
  #endif
  vec3 n=vec3(0.,1.,0.);
  #ifdef SEA_NEAR
    // Lighting follows interpolated world-space heights, not triangle normals.
    vec2 local=p-waterPatch.xy;
    vec2 x=vec2(.26,0.), z=vec2(0.,.26);
    n=normalize(vec3(waveHeight(local-x)-waveHeight(local+x),.52,waveHeight(local-z)-waveHeight(local+z)));
  #endif
  float slope=length(n.xz);
  vec2 wind=ambientWater(p).yz;
  n=normalize(n-vec3(wind.x,0.,wind.y));
  float ripple=0.;
  if(breathStrength>.0){
    vec3 radial;
    float force=breathAt(world,radial);
    float phase=length(radial)*6.-time*14.;
    ripple=force*(.5+.5*cos(phase));
    n.xz+=${WATER_WIND_GAIN.toFixed(1)}*force*(.42*sin(phase)*radial.xz/max(.1,length(radial))+.2*breathAxis.xz);
    n=normalize(n);
  }
  vec3 foam=vec3(0.);
  #ifdef FOUNTAIN
    foam=cascade(p,n);
  #endif
  vec3 v=normalize(cameraPosition-world);
  vec3 reflected=reflect(-v,n);
  float facing=clamp(dot(n,v),0.,1.);
  float fresnel=.035+.61*pow(1.-facing,5.);
  vec3 sky=mix(vec3(.026,.085,.12),vec3(.28,.49,.66),smoothstep(-.08,.65,reflected.y));
  float sun=pow(max(0.,dot(reflected,normalize(vec3(-.4,.76,.42)))),34.);
  vec3 c=mix(vec3(.012,.12,.165),sky,fresnel)+sun*vec3(.24,.30,.32);
  // Highlight the leading face of reconstructed crests, not a fake ring.
  float crest=smoothstep(.03,.30,displacement)*smoothstep(.10,.65,slope);
  c+=${WATER_WIND_GAIN.toFixed(1)}*ripple*ripple*vec3(.38,.55,.58)+crest*vec3(.24,.39,.43);
  gl_FragColor=vec4((c+foam)*mix(1.,.27,night),1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

/** Pools, fountain and pond fallbacks use the same lighting as the distant sea. */
export function makeWaterMaterial(breath: BreathField, weather: WaterWeather) {
  return surfaceMaterial({ ...breath.uniforms, ...weather.uniforms, time: { value: 0 }, night: { value: 0 } })
}

export function makeOceanMaterial(
  base: THREE.ShaderMaterial,
  near = false,
  field: Record<string, THREE.IUniform> = {},
) {
  return surfaceMaterial(base.uniforms, near, field, THREE.DoubleSide)
}

function surfaceMaterial(
  uniforms: Record<string, THREE.IUniform>,
  near = false,
  field: Record<string, THREE.IUniform> = {},
  side: THREE.Side = THREE.FrontSide,
) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side,
    polygonOffset: near,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: -3,
    uniforms: {
      ...uniforms,
      ...waterWeatherUniforms(uniforms),
      waterPatch: uniforms.waterPatch ?? { value: new THREE.Vector4() },
      replaceSeaPatch: { value: false },
      ...field,
    },
    vertexShader: `out vec3 world; out float displacement;\n` + (near ? NEAR_VERTEX : FAR_VERTEX),
    fragmentShader:
      `in vec3 world; in float displacement; out vec4 oceanColor;
#define gl_FragColor oceanColor\n` +
      (near ? '#define SEA_NEAR\n' + HEIGHT : '') +
      SEA_FRAGMENT,
  })
}
