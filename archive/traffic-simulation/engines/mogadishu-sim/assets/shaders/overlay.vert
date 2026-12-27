#version 460 core
layout(location = 0) in vec2 aPos;
uniform vec2 uScale;
uniform vec2 uOffset;
void main() {
  vec2 p = aPos * uScale + uOffset;
  gl_Position = vec4(p, 0.0, 1.0);
}
