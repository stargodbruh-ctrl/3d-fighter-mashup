import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

export function setupRealisticGraphics({ renderer, scene, camera, fighters = [] }) {
  // 1. COLOR GRADING (Tone Mapping + Custom Contrast/Vignette Shader)
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // 2. PROCEDURAL PBR TEXTURES (Albedo, Roughness, Bump via Canvas)
  const pbrMaps = createProceduralPBRTextures();

  // 3. PLANAR REFLECTIONS (Real-time ground reflector)
  const reflectorGeo = new THREE.CircleGeometry(18, 48);
  const groundReflector = new Reflector(reflectorGeo, {
    clipBias: 0.003,
    textureWidth: Math.floor(window.innerWidth * Math.min(window.devicePixelRatio, 1.5) * 0.5),
    textureHeight: Math.floor(window.innerHeight * Math.min(window.devicePixelRatio, 1.5) * 0.5),
    color: 0x778899
  });
  groundReflector.rotation.x = -Math.PI / 2;
  groundReflector.position.y = 0.005;
  scene.add(groundReflector);

  // 4. CLEAR COAT ARENA OVERLAY (Semi-transparent PBR physical surface over reflector)
  const arenaFloorMat = new THREE.MeshPhysicalMaterial({
    map: pbrMaps.albedo,
    roughnessMap: pbrMaps.roughness,
    bumpMap: pbrMaps.bump,
    bumpScale: 0.04,
    metalness: 0.25,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.12,
    reflectivity: 0.9,
    transparent: true,
    opacity: 0.72
  });
  const arenaFloor = new THREE.Mesh(new THREE.CircleGeometry(18, 48), arenaFloorMat);
  arenaFloor.rotation.x = -Math.PI / 2;
  arenaFloor.position.y = 0.01;
  arenaFloor.receiveShadow = true;
  scene.add(arenaFloor);

  // Upgrade fighter materials with Clear Coat & Emissive accents
  fighters.forEach((fighter) => {
    if (!fighter) return;
    applyClearCoatToModel(fighter);
  });

  // 5. PROCEDURAL INSTANCING (Arena Pillars & Floating Dust Particles)
  const instancedEnv = createInstancedArenaDetails(scene, pbrMaps);

  // 6. VOLUMETRIC LIGHTS (Overhead SpotLights + Fake Volumetric God-Ray Cones)
  const volumetrics = createVolumetricStageLights(scene);

  // 7. EMISSIVE BLOOM + COLOR GRADING POST-PROCESSING PIPELINE
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.45, // Bloom strength (subtle so UI/skin doesn't wash out)
    0.4,  // Radius
    0.85  // Threshold (only bright emissives glow)
  );
  composer.addPass(bloomPass);

  const colorGradePass = new ShaderPass(createColorGradingShader());
  composer.addPass(colorGradePass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  // Handle mobile orientation / resize cleanly
  function onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    composer.setSize(w, h);
    bloomPass.resolution.set(w, h);
  }
  window.addEventListener('resize', onResize);

  // Per-frame update hook for instanced dust & volumetric shimmer
  function update(elapsedTime) {
    instancedEnv.update(elapsedTime);
    volumetrics.update(elapsedTime);
    composer.render();
  }

  return {
    update,
    applyClearCoatToModel,
    composer,
    bloomPass
  };
}

// --- HELPER: PROCEDURAL PBR TEXTURES ---
function createProceduralPBRTextures() {
  const size = 512;

  // Albedo Map
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d');
  aCtx.fillStyle = '#1b1f26';
  aCtx.fillRect(0, 0, size, size);

  // Hex / Tile Arena Grid
  aCtx.strokeStyle = '#2d3542';
  aCtx.lineWidth = 4;
  const step = 64;
  for (let i = 0; i <= size; i += step) {
    aCtx.beginPath(); aCtx.moveTo(i, 0); aCtx.lineTo(i, size); aCtx.stroke();
    aCtx.beginPath(); aCtx.moveTo(0, i); aCtx.lineTo(size, i); aCtx.stroke();
  }

  // Roughness & Bump Map
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  rCtx.fillStyle = '#404040';
  rCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4000; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const shade = 45 + Math.floor(Math.random() * 55);
    rCtx.fillStyle = `rgb(${shade},${shade},${shade})`;
    rCtx.fillRect(x, y, 3, 3);
  }

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  const roughness = new THREE.CanvasTexture(roughCanvas);
  const bump = new THREE.CanvasTexture(roughCanvas);

  [albedo, roughness, bump].forEach((tex) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(8, 8);
  });

  return { albedo, roughness, bump };
}

// --- HELPER: CLEAR COAT ON FIGHTER MESHES ---
export function applyClearCoatToModel(model) {
  model.traverse((child) => {
    if (child.isMesh && child.material) {
      child.castShadow = true;
      child.receiveShadow = true;
      const oldMat = child.material;
      if (!oldMat.isMeshPhysicalMaterial) {
        child.material = new THREE.MeshPhysicalMaterial({
          map: oldMat.map || null,
          normalMap: oldMat.normalMap || null,
          roughnessMap: oldMat.roughnessMap || null,
          color: oldMat.color || new THREE.Color(0xffffff),
          roughness: 0.45,
          metalness: 0.1,
          clearcoat: 0.55,
          clearcoatRoughness: 0.25,
          emissive: oldMat.emissive || new THREE.Color(0x000000),
          emissiveIntensity: 1.5
        });
      }
    }
  });
}

// --- HELPER: PROCEDURAL INSTANCING ---
function createInstancedArenaDetails(scene, pbrMaps) {
  // 1. Instanced Perimeter Pillars (48 pillars in 1 draw call)
  const pillarCount = 48;
  const pillarGeo = new THREE.BoxGeometry(0.45, 3.2, 0.45);
  const pillarMat = new THREE.MeshPhysicalMaterial({
    color: 0x222834,
    roughnessMap: pbrMaps.roughness,
    metalness: 0.6,
    roughness: 0.3,
    clearcoat: 0.8
  });
  const pillars = new THREE.InstancedMesh(pillarGeo, pillarMat, pillarCount);
  const dummy = new THREE.Object3D();
  const radius = 18.2;

  for (let i = 0; i < pillarCount; i++) {
    const angle = (i / pillarCount) * Math.PI * 2;
    dummy.position.set(Math.cos(angle) * radius, 1.6, Math.sin(angle) * radius);
    dummy.rotation.y = -angle;
    dummy.updateMatrix();
    pillars.setMatrixAt(i, dummy.matrix);
  }
  scene.add(pillars);

  // 2. Instanced Emissive Neon Ring Accents (Triggers UnrealBloomPass)
  const neonGeo = new THREE.BoxGeometry(0.12, 2.8, 0.12);
  const neonMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff }); // >1.0 luminance via toneMapping
  neonMat.color.multiplyScalar(2.2);
  const neons = new THREE.InstancedMesh(neonGeo, neonMat, pillarCount);

  for (let i = 0; i < pillarCount; i++) {
    const angle = (i / pillarCount) * Math.PI * 2;
    dummy.position.set(Math.cos(angle) * (radius - 0.25), 1.5, Math.sin(angle) * (radius - 0.25));
    dummy.rotation.y = -angle;
    dummy.updateMatrix();
    neons.setMatrixAt(i, dummy.matrix);
  }
  scene.add(neons);

  // 3. Instanced Floating Arena Dust Motes (250 particles in 1 draw call)
  const dustCount = 250;
  const dustGeo = new THREE.PlaneGeometry(0.05, 0.05);
  const dustMat = new THREE.MeshBasicMaterial({
    color: 0x88ccff,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide
  });
  const dustMesh = new THREE.InstancedMesh(dustGeo, dustMat, dustCount);
  const dustSeeds = [];

  for (let i = 0; i < dustCount; i++) {
    dustSeeds.push({
      x: (Math.random() - 0.5) * 26,
      y: 0.3 + Math.random() * 6,
      z: (Math.random() - 0.5) * 26,
      speed: 0.2 + Math.random() * 0.5,
      offset: Math.random() * Math.PI * 2
    });
  }
  scene.add(dustMesh);

  function update(t) {
    for (let i = 0; i < dustCount; i++) {
      const d = dustSeeds[i];
      dummy.position.set(
        d.x + Math.sin(t * d.speed + d.offset) * 0.4,
        d.y + Math.cos(t * d.speed * 0.7 + d.offset) * 0.3,
        d.z
      );
      dummy.rotation.set(t * 0.5, t * 0.3, 0);
      dummy.updateMatrix();
      dustMesh.setMatrixAt(i, dummy.matrix);
    }
    dustMesh.instanceMatrix.needsUpdate = true;
  }

  return { update };
}

// --- HELPER: VOLUMETRIC LIGHT SHAFTS ---
function createVolumetricStageLights(scene) {
  const beamGroup = new THREE.Group();

  // Custom Fresnel-faded additive shader for soft volumetric light cones
  const volumetricMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0x66aaff) },
      uIntensity: { value: 0.14 }
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPosition.xyz;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vec3 viewDir = normalize(vViewPos);
        float edgeFade = pow(abs(dot(vNormal, viewDir)), 1.8);
        float verticalFade = smoothstep(0.0, 0.85, vUv.y) * (1.0 - smoothstep(0.85, 1.0, vUv.y));
        float alpha = edgeFade * verticalFade * uIntensity;
        
