// The original landing page's drifting, domain-warped noise. Render it at
// low resolution and let CSS feather the edges into the page.
const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

const FRAGMENT = `
precision highp float;
uniform vec2 resolution;
uniform float time;

float hash(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 p) {
  vec2 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
             mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
}
float fbm(vec2 p) {
  float v=0., a=.5;
  for(int i=0;i<5;i++){
    v+=a*noise(p);
    p=p*2.02+vec2(1.7,9.2);
    a*=.5;
  }
  return v;
}
void main(){
  vec2 uv=gl_FragCoord.xy/resolution;
  vec2 p=vec2(uv.x*resolution.x/resolution.y,uv.y)*1.6;
  float s=time*.035;
  vec2 q=vec2(fbm(p+vec2(s,-s*.6)),fbm(p+vec2(-s*.8,s*.5)+4.3));
  float f=fbm(p+q*1.8+vec2(s*.7,-s*.2));
  float g=smoothstep(.28,.82,f);
  vec3 fog=mix(vec3(.024,.09,.068), vec3(.1,.43,.285), g);
  fog=mix(fog,vec3(.58,.93,.73),pow(g,3.)*.62);
  gl_FragColor=vec4(fog,1.);
}`;

// The CSS glow remains visible if the device cannot render the shader.
function renderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return; }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return; }
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  if (!buffer) { gl.deleteProgram(program); return; }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  const size = gl.getUniformLocation(program, 'resolution');
  const time = gl.getUniformLocation(program, 'time');
  return {
    draw(seconds: number) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, canvas.width, canvas.height);
      gl.uniform1f(time, seconds);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.classList.add('on');
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      canvas.classList.remove('on');
    },
  };
}

export function startGlow(canvas: HTMLCanvasElement) {
  let scene: ReturnType<typeof renderer>;
  let visible = false;
  let frame = 0;
  let last = 0;
  let seconds = 12;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const tick = (now: number) => {
    if (now - last >= 1000 / 24) {
      seconds += Math.min(now - last, 100) / 1000;
      scene?.draw(seconds);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  };

  // Defer WebGL setup until each section comes into view. A motion
  // preference change, resize or restored context also redraws a still.
  function refresh() {
    cancelAnimationFrame(frame);
    if (!visible || document.hidden) return;
    scene ??= renderer(canvas);
    if (!scene) return;
    const scale = Math.min(0.5, 960 / Math.max(canvas.clientWidth, 1));
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
    scene.draw(seconds);
    if (!motion.matches && document.documentElement.dataset.motion !== 'reduce') {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function lost(e: Event) {
    e.preventDefault();
    cancelAnimationFrame(frame);
    scene?.dispose();
    scene = undefined;
  }
  const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; refresh(); });
  const resize = new ResizeObserver(refresh);
  const prefs = new MutationObserver(refresh);
  intersection.observe(canvas);
  resize.observe(canvas);
  prefs.observe(document.documentElement, { attributeFilter: ['data-motion'] });
  motion.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', refresh);
  return () => {
    intersection.disconnect();
    resize.disconnect();
    prefs.disconnect();
    motion.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
    canvas.removeEventListener('webglcontextlost', lost);
    canvas.removeEventListener('webglcontextrestored', refresh);
    cancelAnimationFrame(frame);
    scene?.dispose();
  };
}
