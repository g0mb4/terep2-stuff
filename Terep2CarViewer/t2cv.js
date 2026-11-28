/*
    Terep2CarViewer

    2026, gmb
*/

import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';

const panel = document.getElementById('ui-panel');
const statusEl = document.getElementById('status')
const cbShowCam = document.getElementById('show-cam');
const cbShowSusp = document.getElementById('show-susp');
const cbShowWheelNorm = document.getElementById('show-wheelnorm');
const cbShowAxis = document.getElementById('show-axis');
const cbShowSegmentLines = document.getElementById('show-seg-lines');
const cbShowSegmentId = document.getElementById('show-seg-id');
const cbShowBodyTex = document.getElementById('show-body-tex');
const cbShowBodyCol = document.getElementById('show-body-col');

const SKIN_WIDTH = 256;
const SKIN_HEIGHT = 200;
const MODEL_SCALE = 256.0;
const PHYS_POSITION_SCALE = 0x1000000;
// Calibrated for the viewer's flat ground; the game default is 0x1800.
const PHYS_GRAVITY = 0x1000;
const UINT16_MAX = 0xFFFF;

let model_points = [];
let model_links = [];
let model_render_cmds = [];
let model_drive = 0;
let model_steer = 0;
let model_steer_used = 0;
let model_wheel_speeds = [];

let carBody = null;
let bodyTexture = null;
let activeWheelMeshes = [];

let globalPalette = null;

const POINT = {
    GEOMETRY: 0,
    WHEEL_REAR: 1,
    WHEEL_FRONT: 2,
    CAMERA: 65535
};

const SEGMENT = {
    SUSP_EXTRA: 0,
    NORMAL: 1,
    SUSP_REAR: 4 | 6,
    SUSP_FRONT: 10 | 12
};

function decodePCX(arrayBuffer, requestedWidth, requestedHeight) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    const HEADER_SIZE = 128;
    const PALETTE_SIZE = 768;

    const id = bytes[0];
    const version = bytes[1];
    const encoding = bytes[2];
    const bpp = bytes[3];
    const colorPlanes = bytes[65];

    if (id !== 0x0A || version !== 5 || encoding !== 1 || bpp !== 8 || colorPlanes !== 1) {
        throw new Error("Invalid PCX file.");
    }

    const minX = view.getUint16(4, true);
    const minY = view.getUint16(6, true);
    const maxX = view.getUint16(8, true);
    const maxY = view.getUint16(10, true);
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;

    if (width < requestedWidth || height < requestedHeight) {
        throw new Error("Invalid PCX dimensions.");
    }

    const bytesPerLine = view.getUint16(66, true);

    const paletteOffset = bytes.length - PALETTE_SIZE;
    const palette = new Uint8Array(PALETTE_SIZE);
    for (let i = 0; i < PALETTE_SIZE; i++) {
        palette[i] = bytes[paletteOffset + i];
    }

    let offset = HEADER_SIZE;
    const indices = new Uint8Array(requestedWidth * requestedHeight);
    const RLE_COUNT_MASK = 0xC0;

    for (let y = 0; y < requestedHeight; y++) {
        let x = 0;
        let scanlineBytes = 0;

        while (scanlineBytes < bytesPerLine) {
            let bytee = bytes[offset++];
            let count = 1;

            if ((bytee & RLE_COUNT_MASK) === RLE_COUNT_MASK) {
                count = bytee & ~RLE_COUNT_MASK;
                bytee = bytes[offset++];
            }

            for (let j = 0; j < count; j++) {
                if (x < requestedWidth) {
                    indices[y * requestedWidth + x] = bytee;
                }
                x++;
                scanlineBytes++;
            }
        }
    }

    return { indices, palette };
}

function loadGlobalPalette(arrayBuffer) {
    const { indices, palette } = decodePCX(arrayBuffer, 256, 256);
    globalPalette = palette;
}

function parsePCXTexture(arrayBuffer) {
    const { indices, palette } = decodePCX(arrayBuffer, SKIN_WIDTH, SKIN_HEIGHT);

    const canvas = document.createElement('canvas');
    canvas.width = SKIN_WIDTH;
    canvas.height = SKIN_HEIGHT;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(SKIN_WIDTH, SKIN_HEIGHT);

    for (let i = 0; i < SKIN_WIDTH * SKIN_HEIGHT; i++) {
        const colorIdx = indices[i];
        const pixelIdx = i * 4;
        imgData.data[pixelIdx]     = globalPalette[colorIdx * 3];         // R
        imgData.data[pixelIdx + 1] = globalPalette[colorIdx * 3 + 1];     // G
        imgData.data[pixelIdx + 2] = globalPalette[colorIdx * 3 + 2];     // B

        // last color is transparent
        if (colorIdx == 255) {
            imgData.data[pixelIdx + 3] = 0;
        // window
        } else if (colorIdx == 240) {
            imgData.data[pixelIdx + 3] = 255 * 0.2; // TODO: it is just a guess
        // glass?
        } else if (colorIdx == 241) {
            imgData.data[pixelIdx]     = 255;
            imgData.data[pixelIdx + 1] = 255;
            imgData.data[pixelIdx + 2] = 255;
            imgData.data[pixelIdx + 3] = 255 * 0.1; // TODO: it is just a guess
        // glass1
        } else if (colorIdx == 242) {
            imgData.data[pixelIdx]     = 255;
            imgData.data[pixelIdx + 1] = 255;
            imgData.data[pixelIdx + 2] = 255;
            imgData.data[pixelIdx + 3] = 255 * 0.1; // TODO: it is just a guess
        // glass2
        } else if (colorIdx == 243) {
            imgData.data[pixelIdx]     = 255;
            imgData.data[pixelIdx + 1] = 255;
            imgData.data[pixelIdx + 2] = 255;
            imgData.data[pixelIdx + 3] = 255 * 0.2;  // TODO: it is just a guess
        } else {
            imgData.data[pixelIdx + 3] = 255;
        }
    }

    ctx.putImageData(imgData, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.flipY = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;

    return texture;
}

function getVec4FromPalette(colorIdx) {
    let R = globalPalette[colorIdx * 3]     / 255.0;
    let G = globalPalette[colorIdx * 3 + 1] / 255.0;
    let B = globalPalette[colorIdx * 3 + 2] / 255.0;

    let A = 1.0;

    // window
    // TODO: it is just a guess
    if (colorIdx == 240) {
        A = 0.2;
    }

    // glass?
    // TODO: it is just a guess
    if (colorIdx == 241) {
        R = 1.0;
        G = 1.0;
        B = 1.0;
        A = 0.1;
    }

    // glass1
    // TODO: it is just a guess
    if (colorIdx == 242) {
        R = 1.0;
        G = 1.0;
        B = 1.0;
        A = 0.1;
    }

    // glass2
    // TODO: it is just a guess
    if (colorIdx == 243) {
        R = 1.0;
        G = 1.0;
        B = 1.0;
        A = 0.2;
    }

    // transparent
    if (colorIdx == 255) {
        A = 0;
    }

    return new THREE.Vector4(R, G, B, A);
}

function getColorFromPalette(colorIdx) {
    return new THREE.Color(
        globalPalette[colorIdx * 3] / 255.0,
        globalPalette[colorIdx * 3 + 1] / 255.0,
        globalPalette[colorIdx * 3 + 2] / 255.0
    );
}

// based on: https://github.com/Zi9/Deformerz/blob/master/docs/TEREP2_DAT_car_model_format.md
function decodeModelCommands(view, modelOffset, fileSize) {
    const read8 = (offset) => modelOffset + offset < fileSize ? view.getUint8(modelOffset + offset) : 0;
    const read16 = (offset) => read8(offset) | (read8(offset + 1) << 8);
    const readS16 = (offset) => (read16(offset) << 16) >> 16;
    const instructions = new Map();
    const pending = [0];

    while (pending.length > 0) {
        const pc = pending.pop();
        if (instructions.has(pc) || pc >= 0x10000) {
            continue;
        }

        const rawOpcode = read8(pc) & 0x1f;
        const opcode = rawOpcode <= 10 || (rawOpcode >= 16 && rawOpcode <= 20) ? rawOpcode : 0;
        const next = [];
        let length = 1;
        let data = null;

        if (opcode === 1) {
            length = 5;
        } else if (opcode === 2 || opcode === 3) {
            length = 7;
        } else if (opcode === 4) {
            const count = read8(pc + 1);
            const polygons = [];
            for (let i = 0; i <= count; i++) {
                polygons.push(read16(pc + 2 + i * 2));
            }
            const colorOffset = pc + 2 + (count + 1) * 2;
            data = {count, polygons, color1: read8(colorOffset), color2: read8(colorOffset + 1)};
            length = 2 + (count + 1) * 2 + 2;
        } else if (opcode === 5) {
            length = 1;
        } else if (opcode === 6) {
            length = 2 + (read8(pc + 1) + 1) * 4;
        } else if (opcode === 7) {
            length = 4 + (read8(pc + 1) + 1) * 4;
        } else if (opcode === 8) {
            const count = read8(pc + 1);
            const polygons = [];
            for (let i = 0; i <= count; i++) {
                const offset = pc + 2 + i * 6;
                polygons.push({
                    pointRef: read16(offset),
                    u: read16(offset + 2) / 0xffff,
                    v: read16(offset + 4) * (256 / 200) / 0xffff
                });
            }
            data = {count, polygons};
            length = 2 + (count + 1) * 6;
        } else if (opcode === 9) {
            length = 21;
        } else if (opcode === 10) {
            const pointRef = read16(pc + 1);
            const axlePoint = read16(pc + 3);
            const unknown2 = read16(pc + 5);
            const wheelSprites = [];
            for (let i = 0; i < 9; i++) {
                const offset = pc + 7 + i * 20;
                const sprite_uv = [];
                for (let j = 0; j < 4; j++) {
                    const uvOffset = offset + 4 + j * 4;
                    sprite_uv.push({
                        u: read16(uvOffset) / 0xffff,
                        v: read16(uvOffset + 2) * (256 / 200) / 0xffff
                    });
                }
                wheelSprites.push({
                    sprite_height: readS16(offset),
                    sprite_width: readS16(offset + 2),
                    sprite_uv
                });
            }
            data = {wheelIndex: pointRef >> 1, isGroundPoint: (pointRef & 1) !== 0, axlePoint, unknown2, wheelSprites};
            length = 1 + 0xba;
        } else if (opcode === 16) {
            next.push((pc + 1 + read16(pc + 1)) & 0xffff);
            next.push((pc + 1 + read16(pc + 3)) & 0xffff);
            length = 5;
        } else if (opcode >= 17 && opcode <= 20) {
            next.push((pc + 3 + read16(pc + 1)) & 0xffff);
            length = 3;
        }

        const fallsThrough = opcode !== 0 && opcode !== 17;
        if (fallsThrough) {
            next.push(pc + length);
        }

        instructions.set(pc, {opcode, length, data});
        pending.push(...next);
    }

    return Array.from(instructions.entries())
        .sort((a, b) => a[0] - b[0])
        .filter(([, instruction]) => instruction.data !== null)
        .map(([, instruction]) => ({type: instruction.opcode, data: instruction.data}));
}

function parseDat(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    let offset = 0;
    model_points = [];
    model_links = [];
    model_render_cmds = [];
    model_drive = view.getUint16(8, true);
    model_steer = view.getInt16(0x0a, true);
    model_steer_used = view.getInt16(0x16, true);
    model_wheel_speeds = Array.from({length: 4}, (_, i) => view.getInt32(0x42 + i * 4, true));

    const header = {
        chunk1_start: view.getUint16(offset, true),
        chunk2_start: view.getUint16(offset + 2, true),
        chunk3_start: view.getUint16(offset + 4, true),
        unknown1: view.getUint16(offset + 6, true),
        engine_type: view.getUint16(offset + 8, true)
    };
    offset += 10;

    let p1Offset = header.chunk1_start;
    const num_model_points = view.getUint16(p1Offset, true);
    p1Offset += 2;

    const POINT1_SIZE = 28;

    for (let i = 0; i < num_model_points; i++) {
        const xVelocity = view.getInt32(p1Offset + 12, true) / PHYS_POSITION_SCALE;
        const yVelocity = view.getInt32(p1Offset + 20, true) / PHYS_POSITION_SCALE;
        const zVelocity = view.getInt32(p1Offset + 16, true) / PHYS_POSITION_SCALE;
        const x = view.getInt32(p1Offset, true) / PHYS_POSITION_SCALE;
        const z = view.getInt32(p1Offset + 4, true) / PHYS_POSITION_SCALE;
        const y = view.getInt32(p1Offset + 8, true) / PHYS_POSITION_SCALE;
        const size = view.getUint16(p1Offset + 24, true);

        const p1 = {
            p: new THREE.Vector3(x, y, z),
            vel: new THREE.Vector3(xVelocity, yVelocity, zVelocity),
            size: size > 0 ? size / MODEL_SCALE : 0,
            radiusUnits: view.getInt16(p1Offset + 24, true),
            radius: view.getInt16(p1Offset + 24, true) / MODEL_SCALE,
            type: view.getUint16(p1Offset + 26, true)
        };

        model_points.push(p1);
        p1Offset += POINT1_SIZE;
    }

    let p2Offset = header.chunk2_start;
    const num_model_links = view.getUint16(p2Offset, true);
    p2Offset += 2;

    const POINT2_SIZE = 14;

    for (let i = 0; i < num_model_links; i++) {
        model_links.push({
            pointA: view.getUint16(p2Offset, true),
            pointB: view.getUint16(p2Offset + 2, true),
            restLength: view.getInt16(p2Offset + 4, true),
            lastLength: view.getInt16(p2Offset + 6, true),
            type: view.getUint16(p2Offset + 8, true),
            springType: view.getUint8(p2Offset + 8),
            softness: view.getUint8(p2Offset + 9),
            minLength: view.getUint16(p2Offset + 10, true),
            maxLength: view.getUint16(p2Offset + 12, true)
        });
        p2Offset += POINT2_SIZE;
    }

    const fileSize = arrayBuffer.byteLength;
    model_render_cmds = decodeModelCommands(view, header.chunk3_start, fileSize);
}

function fixedPoint(value) {
    return Math.trunc(value * PHYS_POSITION_SCALE);
}

function fromFixedPoint(value) {
    return value / PHYS_POSITION_SCALE;
}

function shiftRight(value, bits) {
    return Math.floor(value / (2 ** bits));
}

function toInt16(value) {
    return ((value + 0x8000) & 0xFFFF) - 0x8000;
}

function mulQ31(a, b) {
    return shiftRight(a * b, 31);
}

function mulHigh32(a, b) {
    return shiftRight(a * b, 32);
}

function getWheelDirection(index) {
    if (model_points.length < 8) {
        return new THREE.Vector3(0, 0, 1);
    }

    const a = model_points[7].p.clone().sub(model_points[6].p);
    const b = model_points[4].p.clone().sub(model_points[6].p)
        .add(model_points[5].p.clone().sub(model_points[7].p));
    const axisX = new THREE.Vector3(a.x, a.z, a.y).normalize();
    const axisY = new THREE.Vector3(b.x, b.z, b.y).normalize();
    if (index >= 2 || model_steer === 0) {
        return axisY;
    }

    const angle = model_steer * (2 * Math.PI / 0x10000);
    return axisY.multiplyScalar(Math.cos(angle)).sub(axisX.multiplyScalar(Math.sin(angle)));
}

function setWheelSpeed(index, groundSpeed) {
    const driven = index < 2 ? model_drive !== 0 : (model_drive & 1) !== 0;
    const speed = model_wheel_speeds[index];
    model_wheel_speeds[index] = driven
        ? shiftRight(speed - groundSpeed, 2) + groundSpeed
        : groundSpeed;
}

function physicsTick() {
    model_wheel_speeds = model_wheel_speeds.map((speed) => speed - shiftRight(speed, 7));

    for (const link of model_links) {
        const a = model_points[link.pointA];
        const b = model_points[link.pointB];
        if (!a || !b) {
            continue;
        }

        const px = fixedPoint(a.p.x) - fixedPoint(b.p.x);
        const py = fixedPoint(a.p.y) - fixedPoint(b.p.y);
        const pz = fixedPoint(a.p.z) - fixedPoint(b.p.z);
        const dx = px + fixedPoint(a.vel.x) - fixedPoint(b.vel.x);
        const dy = py + fixedPoint(a.vel.y) - fixedPoint(b.vel.y);
        const dz = pz + fixedPoint(a.vel.z) - fixedPoint(b.vel.z);
        const squaredLength = dx * dx + dy * dy + dz * dz;
        const length = Math.floor(Math.sqrt(Math.floor(squaredLength / 0x100000)));
        let force = 0;
        let springType = link.springType;

        if (link.restLength < 0) {
            link.restLength = link.lastLength = toInt16(length);
            continue;
        }

        if (springType === 1) {
            force = link.restLength - length;
            const signedForce = toInt16(force);
            if (force === 0) {
                continue;
            }
            if (signedForce > 0x800) {
                force = shiftRight(force, 4);
                link.restLength = toInt16(link.restLength - force);
                link.lastLength = link.restLength;
            } else if (signedForce < -0x1000) {
                link.springType |= 0x80;
                continue;
            }
        } else if (length > link.maxLength || length < link.minLength) {
            const limit = length > link.maxLength ? link.maxLength : link.minLength;
            force = shiftRight(limit - length, 1);
            link.lastLength = toInt16(length);
        } else if (springType === 0) {
            continue;
        } else {
            force = Math.trunc((link.restLength - length) / (springType >> 1))
                + shiftRight((link.lastLength & 0xFFFF) - length, 1);
            link.lastLength = toInt16(length);
        }

        if (length === 0) {
            continue;
        }

        const forceX = Math.trunc(px * force / length);
        const forceY = Math.trunc(py * force / length);
        const forceZ = Math.trunc(pz * force / length);
        const softness = (link.softness + 1) & 31;
        const partX = shiftRight(forceX, softness);
        const partY = shiftRight(forceY, softness);
        const partZ = shiftRight(forceZ, softness);
        a.vel.set(
            fromFixedPoint(fixedPoint(a.vel.x) + partX),
            fromFixedPoint(fixedPoint(a.vel.y) + partY),
            fromFixedPoint(fixedPoint(a.vel.z) + partZ)
        );
        b.vel.set(
            fromFixedPoint(fixedPoint(b.vel.x) - (forceX - partX)),
            fromFixedPoint(fixedPoint(b.vel.y) - (forceY - partY)),
            fromFixedPoint(fixedPoint(b.vel.z) - (forceZ - partZ))
        );
    }

    for (let pointIndex = 0; pointIndex < model_points.length; pointIndex++) {
        const point = model_points[pointIndex];
        const p = [
            fixedPoint(point.p.x),
            fixedPoint(point.p.y),
            fixedPoint(point.p.z)
        ];
        const vel = [
            fixedPoint(point.vel.x),
            fixedPoint(point.vel.y) - PHYS_GRAVITY,
            fixedPoint(point.vel.z)
        ];

        if (shiftRight(p[1], 16) <= point.radiusUnits) {
            for (let axis = 0; axis < 3; axis++) {
                vel[axis] -= shiftRight(vel[axis], 12);
            }

            const normal = 0x7FFF0000;
            const normalVelocity = mulQ31(mulQ31(vel[1], normal), normal);
            if (normalVelocity < 0) {
                const bounce = normalVelocity + shiftRight(normalVelocity, 2);
                const normalImpulse = mulHigh32(mulQ31(bounce, normal), normal);
                vel[1] -= normalImpulse;
                p[1] -= normalImpulse * 2;

                const slideX = mulQ31(vel[0], normal);
                const slideZ = mulQ31(vel[2], normal);
                let frictionX = slideX;
                let frictionZ = slideZ;
                const slideTotal = Math.abs(slideX) + Math.abs(slideZ);
                const frictionLimit = Math.trunc(Math.min(-normalVelocity, 0x30000) / 16);
                if (frictionLimit <= shiftRight(slideTotal, 6)) {
                    frictionX = Math.trunc(frictionX / 8);
                    frictionZ = Math.trunc(frictionZ / 8);
                }

                if (point.type !== 0 && point.type !== UINT16_MAX && pointIndex < 4) {
                    const direction = getWheelDirection(pointIndex);
                    const groundLength = Math.hypot(direction.x, direction.y);
                    const slipSin = groundLength > 0
                        ? Math.trunc(-direction.x / groundLength * 0x7FFFFFFF)
                        : 0;
                    const slipCos = groundLength > 0
                        ? Math.trunc(direction.y / groundLength * 0x7FFFFFFF)
                        : 0x7FFFFFFF;
                    let wheelSpeed = -model_wheel_speeds[pointIndex];
                    const wheelSpeedTwice = wheelSpeed * 2;
                    frictionX += mulHigh32(wheelSpeedTwice, slipSin);
                    frictionZ -= mulHigh32(wheelSpeedTwice, slipCos);

                    const along = mulHigh32(frictionX, slipSin) - mulHigh32(frictionZ, slipCos);
                    wheelSpeed -= along;
                    frictionX += mulHigh32(along, slipSin);
                    frictionZ -= mulHigh32(along, slipCos);
                    setWheelSpeed(pointIndex, -wheelSpeed);
                }

                const frictionImpulseX = mulHigh32(frictionX, normal);
                const frictionImpulseZ = mulHigh32(frictionZ, normal);
                vel[0] -= frictionImpulseX;
                vel[2] -= frictionImpulseZ;
                p[0] -= frictionImpulseX;
                p[2] -= frictionImpulseZ;
            }
        }

        p[0] += vel[0];
        p[1] += vel[1];
        p[2] += vel[2];
        point.p.set(fromFixedPoint(p[0]), fromFixedPoint(p[1]), fromFixedPoint(p[2]));
        point.vel.set(fromFixedPoint(vel[0]), fromFixedPoint(vel[1]), fromFixedPoint(vel[2]));
    }
}

function settleModel() {
    model_points.forEach((point) => {
        point.p.y += 100 / MODEL_SCALE;
    });

    const supportTolerance = 0.01;
    const stableTicksRequired = 30;
    const maxTicks = 4000;
    const wheelHeightHistory = [];
    for (let tick = 0; tick < maxTicks; tick++) {
        physicsTick();
        wheelHeightHistory.push(model_points.slice(0, 4).map((point) => point.p.y));
        if (wheelHeightHistory.length > stableTicksRequired) {
            wheelHeightHistory.shift();
        }

        if (wheelHeightHistory.length === stableTicksRequired &&
            model_points.slice(0, 4).every((point, wheelIndex) => {
                const heights = wheelHeightHistory.map((sample) => sample[wheelIndex]);
                const meanHeight = heights.reduce((sum, height) => sum + height, 0) / heights.length;
                return Math.abs(meanHeight - point.radius) < supportTolerance &&
                    Math.max(...heights) - Math.min(...heights) < supportTolerance * 2;
            })) {
            break;
        }
    }

    const lowestWheelBottom = Math.min(...model_points.slice(0, 4).map((point) => point.p.y - point.radius));
    for (const point of model_points) {
        point.p.y -= lowestWheelBottom;
    }
}

function createTextSprite(text, color) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 128;
    canvas.height = 128;

    ctx.fillStyle = color;
    ctx.font = '12px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMaterial = new THREE.SpriteMaterial({ map: texture });
    const sprite = new THREE.Sprite(spriteMaterial);

    return sprite;
}

function createPolygonGeometry(points, uvs = null) {
    let polygonPoints = points.slice();
    let textureCoordinates = uvs;
    if (polygonPoints.length > 3 &&
        polygonPoints[0].distanceToSquared(polygonPoints[polygonPoints.length - 1]) < 1e-12 &&
        (!textureCoordinates ||
            (textureCoordinates[0] === textureCoordinates[textureCoordinates.length - 2] &&
             textureCoordinates[1] === textureCoordinates[textureCoordinates.length - 1]))) {
        polygonPoints = polygonPoints.slice(0, -1);
        if (textureCoordinates) {
            textureCoordinates = textureCoordinates.slice(0, -2);
        }
    }

    const vertices = new Float32Array(polygonPoints.length * 3);
    polygonPoints.forEach((point, index) => {
        vertices.set(point.toArray(), index * 3);
    });

    const normal = new THREE.Vector3();
    for (let index = 0; index < polygonPoints.length; index++) {
        const current = polygonPoints[index];
        const next = polygonPoints[(index + 1) % polygonPoints.length];
        normal.x += (current.y - next.y) * (current.z + next.z);
        normal.y += (current.z - next.z) * (current.x + next.x);
        normal.z += (current.x - next.x) * (current.y + next.y);
    }

    const tangent = polygonPoints[1].clone().sub(polygonPoints[0]);
    if (normal.lengthSq() > 1e-12 && tangent.lengthSq() > 1e-12) {
        normal.normalize();
        tangent.normalize();
        const bitangent = normal.clone().cross(tangent).normalize();
        const contour = polygonPoints.map((point) => {
            const relative = point.clone().sub(polygonPoints[0]);
            return new THREE.Vector2(relative.dot(tangent), relative.dot(bitangent));
        });
        const faces = THREE.ShapeUtils.triangulateShape(contour, []);
        const indices = faces.flatMap(([a, b, c]) => [c, b, a]);

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
        if (textureCoordinates) {
            geometry.setAttribute('uv', new THREE.BufferAttribute(textureCoordinates, 2));
        }
        geometry.setIndex(indices);
        geometry.computeVertexNormals();
        return geometry;
    }

    const indices = [];
    for (let index = 1; index < polygonPoints.length - 1; index++) {
        indices.push(index + 1, index, 0);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    if (textureCoordinates) {
        geometry.setAttribute('uv', new THREE.BufferAttribute(textureCoordinates, 2));
    }
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

function createTexturedSurface(points, uvs, texture) {
    const geometry = createPolygonGeometry(points, uvs);
    const material = new THREE.MeshBasicMaterial({
        map: texture,
        side: THREE.FrontSide,
        transparent: true,
    });

    const mesh = new THREE.Mesh(geometry, material);
    return mesh;
}

function getWheelAxleEnd(wheel) {
    const pointCount = model_points.length;
    if (wheel.axlePoint < pointCount * 2) {
        const axleEnd = model_points[wheel.axlePoint >> 1]?.p;
        if (axleEnd) {
            return axleEnd.clone();
        }
    } else if (wheel.axlePoint === pointCount * 2 && model_points.length > 1) {
        return model_points[0].p.clone().add(getSteeredFrontAxle());
    } else if (wheel.axlePoint === pointCount * 2 + 1 && model_points.length > 1) {
        return model_points[1].p.clone().sub(getSteeredFrontAxle());
    }

    const center = model_points[wheel.wheelIndex].p;
    return center.clone().add(new THREE.Vector3(center.x < 0 ? -1 : 1, 0, 0));
}

function getSteeredFrontAxle() {
    const axisX = model_points[7].p.clone().sub(model_points[6].p).normalize();
    const axisY = model_points[4].p.clone().sub(model_points[6].p)
        .add(model_points[5].p.clone().sub(model_points[7].p))
        .normalize();
    const angle = model_steer_used * (2 * Math.PI / 0x10000);
    return axisX.multiplyScalar(Math.cos(angle))
        .add(axisY.multiplyScalar(Math.sin(angle)))
        .multiplyScalar(0x80 / MODEL_SCALE);
}

function getModelPointPosition(pointRef) {
    if (pointRef & 1) {
        // Odd references are ground projections; this viewer omits shadows.
        return null;
    }
    return model_points[pointRef >> 1]?.p ?? null;
}

function createWheelMesh(wheel) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.max(...wheel.wheelSprites.map(
        (sprite) => Math.hypot(sprite.sprite_height, sprite.sprite_width) / UINT16_MAX
    )));

    const material = new THREE.MeshBasicMaterial({
        map: bodyTexture,
        transparent: true,
        alphaTest: 0.01,
        side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.position.copy(model_points[wheel.wheelIndex].p);
    mesh.userData.wheel = wheel;
    mesh.userData.axleEnd = getWheelAxleEnd(wheel);
    mesh.userData.viewIndex = -1;
    setWheelView(mesh, 4);
    return mesh;
}

function setWheelView(mesh, viewIndex) {
    const sprite = mesh.userData.wheel.wheelSprites[viewIndex];
    const halfHeight = sprite.sprite_height / UINT16_MAX;
    const halfWidth = sprite.sprite_width / UINT16_MAX;
    const positions = mesh.geometry.attributes.position;
    positions.setXYZ(0, -halfWidth, -halfHeight, 0);
    positions.setXYZ(1, halfWidth, -halfHeight, 0);
    positions.setXYZ(2, halfWidth, halfHeight, 0);
    positions.setXYZ(3, -halfWidth, halfHeight, 0);
    positions.needsUpdate = true;

    const uvs = mesh.geometry.attributes.uv;
    sprite.sprite_uv.forEach((uv, i) => uvs.setXY(i, uv.u, uv.v));
    uvs.needsUpdate = true;
    mesh.userData.viewIndex = viewIndex;
}

// source:
// https://github.com/Zi9/Deformers/blob/master/src/Engine/Rendering/DFCarRenderer.c
export function createCarMesh() {
    carBody = new THREE.Group();
    activeWheelMeshes = [];
    const cubeGeo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const wheelStyle = document.querySelector('input[name="wheel-style"]:checked')?.value;
    const vertexStyle = document.querySelector('input[name="vertex-style"]:checked')?.value;

    let vertexID = -1;
    model_points.forEach((pt) => {
        const p = pt.p;
        vertexID += 1;

        if (pt.type === POINT.CAMERA) {
            if (cbShowCam.checked) {
                if (vertexStyle == "cube") {
                    const cubeMat = new THREE.MeshBasicMaterial({ color: 0x00FF00 });
                    const cubeMesh = new THREE.Mesh(cubeGeo, cubeMat);
                    cubeMesh.position.set(p.x, p.y, p.z);
                    carBody.add(cubeMesh);
                }

                if (vertexStyle == "label") {
                    const textSprite = createTextSprite(vertexID.toString(), "#00FF00");
                    textSprite.position.set(p.x, p.y, p.z);
                    carBody.add(textSprite);
                }
            } else {
                return;
            }
        }

        if (pt.type === POINT.GEOMETRY) {
            if (vertexStyle == "cube") {
                const cubeMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
                const cubeMesh = new THREE.Mesh(cubeGeo, cubeMat);
                cubeMesh.position.set(p.x, p.y, p.z);
                carBody.add(cubeMesh);
            }

            if (vertexStyle == "label") {
                const textSprite = createTextSprite(vertexID.toString(), "#000000");
                textSprite.position.set(p.x, p.y, p.z);
                carBody.add(textSprite);
            }
        }

        if (pt.type === POINT.WHEEL_FRONT || pt.type === POINT.WHEEL_REAR) {
            if (pt.size <= 0) return

            const norm = new THREE.Vector3(p.x < 0 ? -1 : 1, 0, 0);
            if (cbShowWheelNorm.checked) {
                const lineGeo = new THREE.BufferGeometry().setFromPoints([
                    p.clone(),
                    p.clone().add(norm.clone().multiplyScalar(0.5))
                ]);
                carBody.add(new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xFF0000 })));
            }

            if (wheelStyle == "simple") {
                if (vertexStyle == "cube") {
                    const cubeMat = new THREE.MeshBasicMaterial({ color: 0xFF00FF });
                    const cubeMesh = new THREE.Mesh(cubeGeo, cubeMat);
                    cubeMesh.position.set(p.x, p.y, p.z);
                    carBody.add(cubeMesh);
                }

                if (vertexStyle == "label") {
                    const textSprite = createTextSprite(vertexID.toString(), "#FF00FF");
                    textSprite.position.set(p.x, p.y, p.z);
                    carBody.add(textSprite);
                }

                const circleGeo = new THREE.BufferGeometry();
                const segments = 32;
                const positions = new Float32Array((segments + 1) * 3);

                for (let i = 0; i <= segments; i++) {
                    const theta = (i / segments) * Math.PI * 2;
                    positions[i * 3]     = 0;                           // x
                    positions[i * 3 + 1] = Math.cos(theta) * pt.size;   // y
                    positions[i * 3 + 2] = Math.sin(theta) * pt.size;   // z
                }

                circleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                const circleMat = new THREE.LineBasicMaterial({ color: 0xFF00FF });
                const circleLine = new THREE.LineLoop(circleGeo, circleMat);
                circleLine.position.set(p.x, p.y, p.z);
                carBody.add(circleLine);
            }
        }
    });

    let segmentID = -1;
    model_links.forEach((seg) => {
        const pA = model_points[seg.pointA].p;
        const pB = model_points[seg.pointB].p;
        segmentID += 1;

        let color = 0xffffff;
        if (seg.type == SEGMENT.SUSP_REAR) {
            if (cbShowSusp.checked) {
                color = 0xff0000;
            } else {
                return;
            }
        }

        if (seg.type == SEGMENT.SUSP_FRONT) {
            if (cbShowSusp.checked) {
                color = 0xff0000;
            } else {
                return;
            }
        }

        if (seg.type == SEGMENT.SUSP_EXTRA) {
            if (cbShowSusp.checked) {
                color = 0xff0000;
            } else {
                return;
            }
        }

        if (model_points[seg.pointA].type == POINT.CAMERA || model_points[seg.pointA].type == POINT.CAMERA) {
            if (cbShowCam.checked) {
                color = 0x00ff00;
            } else {
                return;
            }
        }

        // white bars
        if ((seg.pointA == 13 && seg.pointB == 11) || (seg.pointA == 11 && seg.pointB == 13)) {
            const lineGeo = new THREE.BufferGeometry().setFromPoints([
                pA,
                pB
            ]);

            const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff });
            const line = new THREE.Line(lineGeo, lineMat);
            carBody.add(line);
        }

        if ((seg.pointA == 12 && seg.pointB == 10) || (seg.pointA == 10 && seg.pointB == 12)) {
             const lineGeo = new THREE.BufferGeometry().setFromPoints([
                pA,
                pB
            ]);

            const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff });
            const line = new THREE.Line(lineGeo, lineMat);
            carBody.add(line);
        }

        if (cbShowSegmentLines.checked) {
            const lineGeo = new THREE.BufferGeometry().setFromPoints([
                pA,
                pB
            ]);

            const lineMat = new THREE.LineBasicMaterial({ color });
            const line = new THREE.Line(lineGeo, lineMat);
            carBody.add(line);
        }

        if (cbShowSegmentId.checked) {
            const sX = ((pA.x + pB.x) / 2);
            const sY = ((pA.y + pB.y) / 2);
            const sZ = ((pA.z + pB.z) / 2);

            const textSprite = createTextSprite(segmentID.toString(), "#FFFFFF");
            textSprite.position.set(sX, sY, sZ);
            carBody.add(textSprite);
        }
    });

    if (cbShowBodyCol.checked) {
        for(let i = 0; i < model_render_cmds.length; ++i) {
            if (model_render_cmds[i].type != 4) {
                continue;
            }

            const polygons = model_render_cmds[i].data.polygons;
            const points = polygons.map(getModelPointPosition);
            if (points.some((point) => point === null)) {
                continue;
            }

            if (polygons.length < 3) {
                continue;
            }

            if (model_render_cmds[i].data.color1 == 0 || model_render_cmds[i].data.color2 == 0) {
                continue;
            }

            const color1Idx = model_render_cmds[i].data.color1;
            const color2Idx = model_render_cmds[i].data.color2;
            const color1 = getColorFromPalette(color1Idx);
            const color2 = getColorFromPalette(color2Idx);
            const colorWord = color1Idx | (color2Idx << 8);
            const isShaded = colorWord >= 0xf0f0;
            const opacity = isShaded ? (((colorWord >> 8) - 0xf0 + 1) / 16) : 1.0;

            const geometry = createPolygonGeometry(points);

            const material = new THREE.MeshBasicMaterial({
                color: isShaded ? 0x000000 : color1,
                opacity,
                transparent: isShaded,
                depthWrite: !isShaded,
                onBeforeCompile: (shader) => {
                    if (isShaded) {
                        return;
                    }
                    shader.uniforms.flatColor2 = {value: color2};
                    shader.fragmentShader = shader.fragmentShader.replace(
                        '#include <common>',
                        '#include <common>\nuniform vec3 flatColor2;'
                    ).replace(
                        '#include <color_fragment>',
                        '#include <color_fragment>\nif (mod(floor(gl_FragCoord.x), 2.0) > 0.5) diffuseColor.rgb = flatColor2;'
                    );
                },
                customProgramCacheKey: () => isShaded ? 'flat-shade-overlay' : 'flat-color-dither'
            });

            const mesh = new THREE.Mesh(geometry, material);
            carBody.add(mesh);
        }
    }

    if (cbShowBodyTex.checked) {
        for(let i = 0; i < model_render_cmds.length; ++i) {
            if (model_render_cmds[i].type != 8) {
                continue;
            }

            const polygons = model_render_cmds[i].data.polygons;
            const points = polygons.map((vertex) => getModelPointPosition(vertex.pointRef));
            if (points.some((point) => point === null)) {
                continue;
            }

            if (polygons.length < 3) {
                continue;
            }

            const uvs = new Float32Array(polygons.length * 2);
            polygons.forEach((polygon, index) => {
                uvs.set([polygon.u, polygon.v], index * 2);
            });
            const mesh = createTexturedSurface(points, uvs, bodyTexture);
            carBody.add(mesh);
        }
    }
    
    if (wheelStyle == "textured") {
        for (const command of model_render_cmds) {
            if (command.type !== 10) {
                continue;
            }

            const wheel = command.data;
            if (wheel.isGroundPoint) {
                continue;
            }
            if (!model_points[wheel.wheelIndex]) {
                console.warn(`Wheel references missing model point ${wheel.wheelIndex}`);
                continue;
            }
            const mesh = createWheelMesh(wheel);
            activeWheelMeshes.push(mesh);
            carBody.add(mesh);
        }
    }

    return carBody;
}

const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color().setRGB( 0.5, 0.5, 0.5 );

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.up.set(0, 1, 0);
camera.position.set(-2, 1, -2);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
container.appendChild(renderer.domElement);

const controls = new TrackballControls(camera, renderer.domElement);
controls.rotateSpeed = 8;
controls.zoomSpeed = 8;
controls.panSpeed = 8;

function centerControlsOnCar() {
    const points = model_points
        .filter((point) => point.type !== POINT.CAMERA)
        .map((point) => point.p);
    if (points.length === 0) {
        return;
    }

    const center = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    const offset = center.clone().sub(controls.target);
    controls.target.copy(center);
    camera.position.add(offset);
    camera.lookAt(center);
    controls.update();
}

function addScene() {
    scene.clear();

    const carBody = createCarMesh();
    scene.add(carBody);

    if (cbShowAxis.checked) {
        const axesHelper = new THREE.AxesHelper( 1 );
        axesHelper.setColors(0xFF0000, 0x00FF00, 0x0000FF);
        scene.add(axesHelper);
    }
}

async function loadCar(datFile, pcxFile, palFile) {
    try {
        const [datRes, pcxRes, palRes] = await Promise.all([
            fetch(datFile),
            fetch(pcxFile),
            fetch(palFile)
        ]);

        if (!datRes.ok) throw new Error(`Failed to locate '${datFile}'`);
        if (!pcxRes.ok) throw new Error(`Failed to locate '${pcxFile}'`);
        if (!palRes.ok) throw new Error(`Failed to locate '${palFile}'`);

        const [datBuffer, pcxBuffer, palBuffer] = await Promise.all([
            datRes.arrayBuffer(),
            pcxRes.arrayBuffer(),
            palRes.arrayBuffer()
        ]);

        loadGlobalPalette(palBuffer);

        bodyTexture = parsePCXTexture(pcxBuffer);

        parseDat(datBuffer);
        settleModel();
        centerControlsOnCar();
        addScene();

        statusEl.innerHTML = `DAT: ${datFile}<br>` +
                             `PCX: ${pcxFile}<br>` +
                             `PAL: ${palFile}<br><br>`;

        statusEl.innerHTML += "Controls:<br>" +
                              " • Left click + drag to rotate<br>" +
                              " • Right click + drag to pan<br>" +
                              " • Scroll to zoom<br>" +
                              " • Press 'h' to hide/show this panel";
    } catch (err) {
        console.error(err);
        statusEl.innerHTML = `<span style="color: #ff6b6b;">Error: ${err.message}</span>`;
    }
}

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

const camPos = new THREE.Vector3();
const camDir = new THREE.Vector3();
const wheelAxle = new THREE.Vector3();
const axleStartWorld = new THREE.Vector3();
const axleEndWorld = new THREE.Vector3();
const axleStartNdc = new THREE.Vector3();
const axleEndNdc = new THREE.Vector3();
const cameraWorldQuat = new THREE.Quaternion();
const parentWorldQuat = new THREE.Quaternion();
const parentInvQuat = new THREE.Quaternion();
const cameraLocalQuat = new THREE.Quaternion();
const cameraRight = new THREE.Vector3(1, 0, 0);
const cameraUp = new THREE.Vector3();
const xAxis = new THREE.Vector3();
const yAxis = new THREE.Vector3();
const zAxis = new THREE.Vector3();
const basis = new THREE.Matrix4();
const wheelQuat = new THREE.Quaternion();

function drawWheelTextures() {
    if (activeWheelMeshes.length === 0) {
        return;
    }

    camera.getWorldPosition(camPos);
    const parentGroup = activeWheelMeshes[0].parent;
    if (!parentGroup) {
        return;
    }

    parentGroup.updateWorldMatrix(true, false);
    parentGroup.worldToLocal(camPos);
    camera.updateMatrixWorld();
    camera.getWorldQuaternion(cameraWorldQuat);
    parentGroup.getWorldQuaternion(parentWorldQuat);
    parentInvQuat.copy(parentWorldQuat).invert();
    cameraLocalQuat.copy(parentInvQuat).multiply(cameraWorldQuat);

    activeWheelMeshes.forEach((mesh) => {
        camDir.subVectors(camPos, mesh.position);
        if (camDir.lengthSq() < 1e-8) {
            return;
        }
        camDir.normalize();

        wheelAxle.subVectors(mesh.userData.axleEnd, mesh.position);
        if (wheelAxle.lengthSq() < 1e-8) {
            return;
        }
        wheelAxle.normalize();

        // The source renderer's sight vector points from the camera to the wheel.
        const cosine = THREE.MathUtils.clamp(-camDir.dot(wheelAxle), -1, 1);
        const viewIndex = Math.round(Math.acos(cosine) / (Math.PI / 8));
        if (mesh.userData.viewIndex !== viewIndex) {
            setWheelView(mesh, viewIndex);
        }

        parentGroup.localToWorld(axleStartWorld.copy(mesh.position));
        parentGroup.localToWorld(axleEndWorld.copy(mesh.userData.axleEnd));
        axleStartNdc.copy(axleStartWorld).project(camera);
        axleEndNdc.copy(axleEndWorld).project(camera);
        const dx = (axleEndNdc.x - axleStartNdc.x) * renderer.domElement.clientWidth;
        // NDC y is up; the source renderer measures screen y down.
        const dy = (axleStartNdc.y - axleEndNdc.y) * renderer.domElement.clientHeight;
        const angle = Math.atan2(dx, dy);

        // The source wheel quad is screen-aligned, not aimed at the camera ray.
        cameraRight.set(1, 0, 0).applyQuaternion(cameraLocalQuat);
        cameraUp.set(0, 1, 0).applyQuaternion(cameraLocalQuat);

        xAxis.copy(cameraRight).multiplyScalar(Math.sin(angle))
            .addScaledVector(cameraUp, -Math.cos(angle)).normalize();
        yAxis.copy(cameraRight).multiplyScalar(Math.cos(angle))
            .addScaledVector(cameraUp, Math.sin(angle)).normalize();
        zAxis.crossVectors(xAxis, yAxis).normalize();

        basis.makeBasis(xAxis, yAxis, zAxis);
        wheelQuat.setFromRotationMatrix(basis);
        mesh.quaternion.copy(wheelQuat);
    });
}

function animate() {
    requestAnimationFrame(animate);
    controls.update();

    const wheelStyle = document.querySelector('input[name="wheel-style"]:checked')?.value;
    if (wheelStyle == "textured") {
        drawWheelTextures();
    }

    renderer.render(scene, camera);
}

export function initTerep2CarViewer(datFile, pcxFile, palFile) {
    cbShowCam.addEventListener('change', (event) => {
        addScene();
    });

    cbShowSusp.addEventListener('change', (event) => {
        addScene();
    });

    cbShowWheelNorm.addEventListener('change', (event) => {
        addScene();
    });

    cbShowAxis.addEventListener('change', (event) => {
        addScene();
    });

    panel.addEventListener('change', (event) => {
        if (event.target.name === 'wheel-style') {
            addScene();
        }
        if (event.target.name === 'vertex-style') {
            addScene();
        }
    })

    cbShowSegmentLines.addEventListener('change', (event) => {
        addScene();
    });

    cbShowSegmentId.addEventListener('change', (event) => {
        addScene();
    });

    cbShowBodyTex.addEventListener('change', (event) => {
        addScene();
    });

    cbShowBodyCol.addEventListener('change', (event) => {
        addScene();
    });

    loadCar(datFile, pcxFile, palFile);
    animate();
}
