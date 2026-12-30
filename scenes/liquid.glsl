/*{"name":"Liquid light","engine":"shader","description":"Slow folds of coloured light. A background for titles and cards.","duration":8,"files":[],"fields":[{"key":"warm","label":"Main colour","kind":"color","default":"#ff3b5c"},{"key":"cool","label":"Second colour","kind":"color","default":"#2de2ff"},{"key":"speed","label":"Speed","kind":"number","default":"0.5","min":0.1,"max":2},{"key":"folds","label":"Folds","kind":"number","default":"2.2","min":1,"max":5}]}*/
mat2 turn(float a) { float s = sin(a), c = cos(a); return mat2(c, -s, s, c); }

void mainImage(out vec4 color, in vec2 pixel) {
  vec2 p = (pixel - iResolution.xy * .5) / iResolution.y;
  float t = iTime * speed;
  vec2 q = p * folds;
  float ridge = 0.;
  for (int i = 1; i < 6; i++) {
    q *= turn(.55);
    q += vec2(sin(q.y * 1.4 + t + float(i) * 1.7), cos(q.x * 1.2 - t * .8)) * .55;
    ridge += .018 / (abs(sin(q.x + q.y * .6)) + .035) / float(i);
  }
  float mixing = .5 + .5 * sin(q.x * .9 + q.y * .7);
  vec3 c = mix(warm, cool, smoothstep(.35, .95, mixing)) * ridge * 1.5;
  c += mix(warm, cool, mixing) * .035;
  c *= 1. - .55 * dot(p, p);
  // Rolls the brightest parts off, and hides steps in the dark ones.
  c = 1. - exp(-c * 1.35);
  c += (fract(sin(dot(pixel, vec2(12.9898, 78.233)) + iTime) * 43758.5453) - .5) / 160.;
  color = vec4(c, 1.);
}
