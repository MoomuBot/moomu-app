// A single draw keeps the silhouette, studio lights and ground on the same clock.
// Coordinates are in logo widths, with the extra space below reserved for the floor.
const vertex = `#version 300 es
out vec2 position;
void main() {
  vec2 v = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  position = vec2(v.x, 1.0 - v.y) * vec2(1.0, 1.14);
  gl_Position = vec4(2.0 * v - 1.0, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 position;
out vec4 color;
uniform sampler2D artwork;
uniform float phase;
uniform vec2 look;

float sq(float x) { return x*x; }
float heightAt(vec2 uv) {
  // Filter out the etched lines before estimating the bevel. The blue channel
  // distinguishes the dark cobalt face from the background and eye openings.
  return smoothstep(.02, .19, textureLod(artwork, uv, 4.5).b);
}
float strip(float x, float width) {
  return 1.0 / (1.0 + sq(x/width));
}

void main() {
  float lift = .5 - .5*cos(phase);
  float drift = sin(phase) * .012 + look.x * .008;
  float roll = .023*sin(phase + .45) + .018*look.x;
  vec2 tilt = vec2(.061*sin(phase-.8), .043*cos(phase+.6)) + look*vec2(.085,.07);
  vec2 p = position - vec2(.5 + drift, .508 - .047*lift + look.y*.005);
  p = mat2(cos(roll),-sin(roll),sin(roll),cos(roll))*p;
  // Intersect the viewing ray with the tilted face and offset the raised
  // surface slightly relative to the recessed sides.
  p /= 1.0 + .47*dot(p,tilt);
  vec2 uv = p + .5;
  uv += tilt * (.024*(1.0-heightAt(uv)));
  vec3 base = texture(artwork, uv).rgb;
  vec3 ink = vec3(3.,4.,7.)/255.;
  vec3 scene = ink + vec3(.025,.054,.24)*exp(-16.*dot(p,p));
  float glass = smoothstep(.02,.21,base.b);

  if (glass > 0.) {
    vec2 d = vec2(.008,0.);
    vec2 slope = vec2(heightAt(uv+d)-heightAt(uv-d), heightAt(uv+d.yx)-heightAt(uv-d.yx));
    vec3 normal = normalize(vec3(.38*p - .84*slope + tilt, 1.));
    vec3 ray = reflect(normalize(vec3(.52*p,-1.)),normal);
    vec2 r = ray.xy - .26*look;
    // A softbox with a narrow white edge and a second, cooler strip on
    // the return side. The reflected direction bends around both eye rims.
    float a = r.y - .59*r.x + .22*sq(r.x) - .47*sin(phase-.9);
    float b = r.y - .88*r.x + .45 + .35*cos(phase);
    float edge = min(1.,length(slope)*1.4);
    vec3 spec = vec3(.23,.47,1.) * (.29*strip(a,.105) + .17*strip(b,.055));
    spec += vec3(.83,.94,1.) * (.33*strip(a-.051,.018)+.14*strip(b+.024,.009));
    spec += edge*vec3(.19,.33,.56)*(strip(a,.22)+.62*strip(b,.16));
    vec3 lit = base + spec * glass * (1.-.6*base);
    scene = 1. - (1.-scene)*(1.-lit);
  }

  if (position.y > .86) {
    // The reflected rim travels away from the object as it rises. Higher
    // mip levels spread its light over a wider patch of the floor.
    float x = position.x - .5 - drift;
    float y = position.y - .956 + .034*x - .012*lift;
    float spread = 1. + .32*lift;
    float pool = exp(-sq(x/(.273*spread))-sq(y/(.036*spread)));
    float core = exp(-sq(x/.29)-sq(y/(.008*spread)));
    vec2 mirror = vec2(.5 + x/spread, .845 - 3.8*(y-roll*x));
    vec3 reflected = textureLod(artwork,mirror,4.9+1.65*lift+abs(y)*19.).rgb;
    float contact = exp(-sq(x/(.28-.06*lift))-sq((y+.013)/.014));
    vec3 floorLight = vec3(.055,.145,.72)*pool + vec3(.12,.22,.57)*core;
    floorLight += reflected * exp(-sq(y/.058)-sq(x/.39));
    floorLight *= (1.-.58*contact)*(.56-.32*lift);
    scene += floorLight*smoothstep(.86,.918,position.y);
  }
  // Fade the outermost pixels into the existing header background.
  float fade = smoothstep(0.,.038,min(position.x,1.-position.x)) *
               smoothstep(0.,.055,min(position.y,1.14-position.y));
  color = vec4(scene,fade*(1.-smoothstep(.96,1.12,position.y)));
}`;

// Leave the original image visible whenever GPU rendering is unavailable.
export function createGlass(canvas: HTMLCanvasElement, source: HTMLImageElement) {
  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, premultipliedAlpha: false, powerPreference: 'low-power',
  });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return; }
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  const texture = gl.createTexture();
  if (!texture) { gl.deleteProgram(program); return; }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  const phase = gl.getUniformLocation(program, 'phase');
  const look = gl.getUniformLocation(program, 'look');
  return {
    resize(width: number) {
      canvas.width = Math.min(1100, Math.round(width * devicePixelRatio));
      canvas.height = Math.round(canvas.width * 1.14);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(angle: number, x: number, y: number) {
      gl.uniform1f(phase, angle);
      gl.uniform2f(look, x, y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
    },
  };
}
