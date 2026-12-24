import * as THREE from 'three'

/**
 * Keycap model, generated in code: a hollow shell with a dished top and a cross-slot stem inside.
 *
 * It is swept from a profile, with exact normals, instead of extruded. Vertices are shared, so it looks
 * smooth with fewer of them than an extrusion, and the shading of the hollow is baked into vertex
 * colours: the detail costs no extra textures, lights or draw calls.
 */

/** Curvature of the spherical dish: height gained per squared distance from the centre. */
const DISH = 0.24
const TOP_Z = 0.31
const BASE_Z = -0.31
/** Half width of the top face, up to where its edge starts to round. */
const FACE_HALF = 0.335
const EDGE_RADIUS = 0.07
const BASE_HALF = 0.49
const LIP_RADIUS = 0.018

const CORNER_SEGMENTS = 8
const SIDE_SEGMENTS = 3
const EDGE_SEGMENTS = 5

const STEM_RADIUS = 0.15
const STEM_END_Z = -0.2
const STEM_SEGMENTS = 20
const SLOT_LENGTH = 0.105
const SLOT_WIDTH = 0.034
const SLOT_FLOOR_Z = 0.02
const CEILING_Z = 0.13

/** Keeps the legend clear of the face; both are polygonal, so they never match exactly. */
const LEGEND_GAP = 0.004
const LEGEND_SEGMENTS = 5
/** Share of the legend texture that is drawn: its margins are always empty, and blending them costs time. */
const LEGEND_CROP = 0.875

/** Lift of the dish at a point, zero at the middle of each side of the top face. */
const dishAt = (x: number, y: number): number => DISH * (x * x + y * y - FACE_HALF * FACE_HALF)

/** One horizontal rounded-square section of the shell. */
interface Ring {
  half: number
  radius: number
  z: number
  /** Direction of the profile at this ring: change of half width, corner radius and height. */
  tangent: [half: number, radius: number, z: number]
  /** How much of the dish still bends this ring, 0 to 1. */
  dish: number
  /** Baked occlusion, 1 for fully lit. */
  shade: number
}

class MeshBuilder {
  private readonly positions: number[] = []
  private readonly normals: number[] = []
  private readonly colors: number[] = []
  private readonly indices: number[] = []

  vertex(x: number, y: number, z: number, normal: THREE.Vector3, shade: number): number {
    this.positions.push(x, y, z)
    this.normals.push(normal.x, normal.y, normal.z)
    this.colors.push(shade, shade, shade)
    return this.positions.length / 3 - 1
  }

  /** Adds a triangle, wound to face the same way as its normals. */
  triangle(a: number, b: number, c: number): void {
    const point = (index: number) => new THREE.Vector3().fromArray(this.positions, index * 3)
    const origin = point(a)
    const face = point(b).sub(origin).cross(point(c).sub(origin))
    if (face.lengthSq() < 1e-14) return
    const normal = new THREE.Vector3()
    for (const index of [a, b, c]) normal.add(new THREE.Vector3().fromArray(this.normals, index * 3))
    if (face.dot(normal) < 0) this.indices.push(a, c, b)
    else this.indices.push(a, b, c)
  }

  /** Joins two loops with the same number of vertices. */
  bridge(from: readonly number[], to: readonly number[]): void {
    from.forEach((start, index) => {
      const next = (index + 1) % from.length
      this.triangle(start, from[next], to[next])
      this.triangle(start, to[next], to[index])
    })
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    geometry.setIndex(this.indices)
    geometry.computeBoundingSphere()
    return geometry
  }
}

/** Adds a rounded-square loop. Normals come from the profile direction, so shading is exact. */
function addRing(
  mesh: MeshBuilder,
  ring: Ring,
  cornerSegments = CORNER_SEGMENTS,
  sideSegments = SIDE_SEGMENTS,
): number[] {
  const { half, radius, z, tangent, dish, shade } = ring
  const [halfStep, radiusStep, zStep] = tangent
  const inset = half - radius
  const loop: number[] = []
  const add = (x: number, y: number, outX: number, outY: number, cornerX: number, cornerY: number) => {
    const outward = (halfStep - radiusStep) * (cornerX * outX + cornerY * outY) + radiusStep
    // Bending a surface by a height field shears its normals by the slope of that field.
    const slope = 2 * DISH * dish * outward
    const normal = new THREE.Vector3(-zStep * outX - slope * x, -zStep * outY - slope * y, outward)
    loop.push(mesh.vertex(x, y, z + dish * dishAt(x, y), normal.normalize(), shade))
  }

  for (let corner = 0; corner < 4; corner++) {
    const start = (corner * Math.PI) / 2
    const cornerX = corner === 0 || corner === 3 ? 1 : -1
    const cornerY = corner < 2 ? 1 : -1
    for (let step = 0; step <= cornerSegments; step++) {
      const angle = start + (step / cornerSegments) * (Math.PI / 2)
      const outX = Math.cos(angle)
      const outY = Math.sin(angle)
      add(cornerX * inset + radius * outX, cornerY * inset + radius * outY, outX, outY, cornerX, cornerY)
    }
    // The straight side up to the next corner.
    const end = start + Math.PI / 2
    const outX = Math.round(Math.cos(end))
    const outY = Math.round(Math.sin(end))
    for (let step = 1; step < sideSegments; step++) {
      const along = inset * (1 - (2 * step) / sideSegments)
      add(half * outX + along * outY, half * outY - along * outX, outX, outY, outX, outY)
    }
  }
  return loop
}

function addStrip(mesh: MeshBuilder, rings: readonly Ring[]): void {
  const loops = rings.map((ring) => addRing(mesh, ring))
  for (let index = 1; index < loops.length; index++) mesh.bridge(loops[index - 1], loops[index])
}

const UP = new THREE.Vector3(0, 0, 1)
const DOWN = new THREE.Vector3(0, 0, -1)

function addOuterShell(mesh: MeshBuilder): void {
  const flat: Ring['tangent'] = [1, 1, 0]
  const faceRadius = 0.12
  const face = [0.25, 0.5, 0.75].map((share): Ring => {
    return { half: FACE_HALF * share, radius: faceRadius * share, z: TOP_Z, tangent: flat, dish: 1, shade: 1 }
  })

  // The rounded edge ends exactly at the slope of the side wall.
  const wallAngle = Math.atan2(TOP_Z - BASE_Z, BASE_HALF - FACE_HALF - EDGE_RADIUS)
  const edge = Array.from({ length: EDGE_SEGMENTS + 1 }, (_, step): Ring => {
    const angle = (step / EDGE_SEGMENTS) * wallAngle
    const offset = EDGE_RADIUS * Math.sin(angle)
    return {
      half: FACE_HALF + offset,
      radius: faceRadius + offset,
      z: TOP_Z - EDGE_RADIUS * (1 - Math.cos(angle)),
      tangent: [Math.cos(angle), Math.cos(angle), -Math.sin(angle)],
      dish: 1,
      shade: 1,
    }
  })

  const shoulder = edge[EDGE_SEGMENTS]
  const baseRadius = 0.16
  const drop = BASE_Z + LIP_RADIUS - shoulder.z
  const wallTangent: Ring['tangent'] = [BASE_HALF - shoulder.half, baseRadius - shoulder.radius, drop]
  const wall = [0.5, 1].map((share): Ring => {
    return {
      half: shoulder.half + wallTangent[0] * share,
      radius: shoulder.radius + wallTangent[1] * share,
      z: shoulder.z + drop * share,
      tangent: wallTangent,
      dish: 1 - share,
      shade: 1 - 0.14 * share * share,
    }
  })
  const lip: Ring = {
    half: BASE_HALF - LIP_RADIUS,
    radius: baseRadius - LIP_RADIUS,
    z: BASE_Z,
    tangent: [-1, -1, 0],
    dish: 0,
    shade: 0.86,
  }

  const rings = [...face, ...edge, ...wall, lip]
  const loops = rings.map((ring) => addRing(mesh, ring))
  const centre = mesh.vertex(0, 0, TOP_Z + dishAt(0, 0), UP, 1)
  mesh.bridge(
    loops[0],
    loops[0].map(() => centre),
  )
  for (let index = 1; index < loops.length; index++) mesh.bridge(loops[index - 1], loops[index])
}

function addHollow(mesh: MeshBuilder): void {
  const mouth = { half: 0.425, radius: 0.1, z: BASE_Z, dish: 0 }
  const top = { half: 0.335, radius: 0.08, z: CEILING_Z, dish: 0 }
  const up: Ring['tangent'] = [top.half - mouth.half, top.radius - mouth.radius, top.z - mouth.z]
  const inward: Ring['tangent'] = [-1, -1, 0]

  addStrip(mesh, [
    {
      half: BASE_HALF - LIP_RADIUS,
      radius: 0.16 - LIP_RADIUS,
      z: BASE_Z,
      tangent: inward,
      dish: 0,
      shade: 0.86,
    },
    { ...mouth, tangent: inward, shade: 0.86 },
  ])
  addStrip(mesh, [
    { ...mouth, tangent: up, shade: 0.7 },
    { ...top, tangent: up, shade: 0.3 },
  ])
  const ceiling = addRing(mesh, { ...top, tangent: inward, shade: 0.3 })
  const centre = mesh.vertex(0, 0, CEILING_Z, DOWN, 0.3)
  mesh.bridge(
    ceiling,
    ceiling.map(() => centre),
  )
}

/** The post that would clip onto the switch, with its cross-shaped slot. */
function addStem(mesh: MeshBuilder): void {
  const rim: THREE.Vector2[] = []
  const root: number[] = []
  const end: number[] = []
  for (let step = 0; step < STEM_SEGMENTS; step++) {
    const angle = (step / STEM_SEGMENTS) * Math.PI * 2
    const out = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0)
    const [x, y] = [out.x * STEM_RADIUS, out.y * STEM_RADIUS]
    rim.push(new THREE.Vector2(x, y))
    root.push(mesh.vertex(x, y, CEILING_Z, out, 0.3))
    end.push(mesh.vertex(x, y, STEM_END_Z, out, 0.8))
  }
  mesh.bridge(root, end)

  const [long, short] = [SLOT_LENGTH, SLOT_WIDTH]
  const slot = [
    [long, -short],
    [long, short],
    [short, short],
    [short, long],
    [-short, long],
    [-short, short],
    [-long, short],
    [-long, -short],
    [-short, -short],
    [-short, -long],
    [short, -long],
    [short, -short],
  ].map(([x, y]) => new THREE.Vector2(x, y))

  const face = [...rim, ...slot].map(({ x, y }) => mesh.vertex(x, y, STEM_END_Z, DOWN, 0.85))
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(rim, [slot])) {
    mesh.triangle(face[a], face[b], face[c])
  }

  slot.forEach((from, index) => {
    const to = slot[(index + 1) % slot.length]
    const inwards = new THREE.Vector3(from.y - to.y, to.x - from.x, 0).normalize()
    const corners = [
      mesh.vertex(from.x, from.y, STEM_END_Z, inwards, 0.5),
      mesh.vertex(to.x, to.y, STEM_END_Z, inwards, 0.5),
      mesh.vertex(to.x, to.y, SLOT_FLOOR_Z, inwards, 0.12),
      mesh.vertex(from.x, from.y, SLOT_FLOOR_Z, inwards, 0.12),
    ]
    mesh.triangle(corners[0], corners[1], corners[2])
    mesh.triangle(corners[0], corners[2], corners[3])
  })
  const floor = slot.map(({ x, y }) => mesh.vertex(x, y, SLOT_FLOOR_Z, DOWN, 0.12))
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(slot, [])) {
    mesh.triangle(floor[a], floor[b], floor[c])
  }
}

/** Needs a material with `vertexColors`. */
export function createKeyGeometry(): THREE.BufferGeometry {
  const mesh = new MeshBuilder()
  // The shell goes first: from the front it hides the inside, which the GPU then skips shading.
  addOuterShell(mesh)
  // From behind, the stem likewise hides part of the hollow.
  addStem(mesh)
  addHollow(mesh)
  return mesh.build()
}

/** Square patch that follows the dish, so legends look printed on the key. */
export function createLegendGeometry(size: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(
    size * LEGEND_CROP,
    size * LEGEND_CROP,
    LEGEND_SEGMENTS,
    LEGEND_SEGMENTS,
  )
  const { position, normal, uv } = geometry.attributes
  const direction = new THREE.Vector3()
  for (let index = 0; index < position.count; index++) {
    const x = position.getX(index)
    const y = position.getY(index)
    position.setZ(index, TOP_Z + dishAt(x, y) + LEGEND_GAP)
    uv.setXY(index, x / size + 0.5, y / size + 0.5)
    direction.set(-2 * DISH * x, -2 * DISH * y, 1).normalize()
    normal.setXYZ(index, direction.x, direction.y, direction.z)
  }
  geometry.computeBoundingSphere()
  return geometry
}

/** Closed low-poly hull used only to find the key under the pointer, which happens every frame. */
export function createHitGeometry(): THREE.BufferGeometry {
  const mesh = new MeshBuilder()
  const ring = (half: number, radius: number, z: number) =>
    addRing(mesh, { half, radius, z, tangent: [0, 0, -1], dish: 0, shade: 1 }, 2, 1)
  const top = ring(FACE_HALF + EDGE_RADIUS * 0.7, 0.17, TOP_Z)
  const base = ring(BASE_HALF, 0.16, BASE_Z)
  mesh.bridge(top, base)
  const topCentre = mesh.vertex(0, 0, TOP_Z, UP, 1)
  const baseCentre = mesh.vertex(0, 0, BASE_Z, DOWN, 1)
  mesh.bridge(
    top,
    top.map(() => topCentre),
  )
  mesh.bridge(
    base,
    base.map(() => baseCentre),
  )
  return mesh.build()
}
