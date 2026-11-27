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
const PHYS_LINK_SCALE = 16384.0;
const UINT16_MAX = 0xFFFF;

let model_points = [];
let model_links = [];
let model_render_cmds = [];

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

// based on: https://github.com/Zi9/Deformerz/blob/master/docs/TEREP2_DAT_car_model_format.md
function parseDat(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    let offset = 0;
    model_points = [];
    model_links = [];
    model_render_cmds = [];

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
        const x = view.getInt16(p1Offset + 2, true) / MODEL_SCALE;
        const z = view.getInt16(p1Offset + 6, true) / MODEL_SCALE;
        const y = view.getInt16(p1Offset + 10, true) / MODEL_SCALE;
        const size = view.getUint16(p1Offset + 24, true);

        const p1 = {
            p: new THREE.Vector3(x, y, z),
            size: size > 0 ? size / MODEL_SCALE : 0,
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
            lenght1: view.getUint16(p2Offset + 4, true) / PHYS_LINK_SCALE,
            lenght2: view.getUint16(p2Offset + 6, true) / PHYS_LINK_SCALE,
            type: view.getUint16(p2Offset + 8, true),
            minLength: view.getUint16(p2Offset + 10, true) / PHYS_LINK_SCALE,
            maxLength: view.getUint16(p2Offset + 12, true) / PHYS_LINK_SCALE
        });
        p2Offset += POINT2_SIZE;
    }

    let p3Offset = header.chunk3_start;
    const fileSize = arrayBuffer.byteLength;

    while (p3Offset < fileSize) {
        const type = view.getUint8(p3Offset);
        p3Offset += 1;

        let dataPoint = { type, data: null };

        if (type === 0) {
            // Nothing
        } else if (type === 1) {
            const cameraPointIndex = view.getUint16(p3Offset, true);
            const unknown1 = view.getUint8(p3Offset+2);
            const unknown2 = view.getUint8(p3Offset+3);
            p3Offset += 4;
            dataPoint.data = {cameraPointIndex, unknown1, unknown2};
        } else if (type === 3) {
            const data = [];
            for (let j = 0; j < 6; j++) {
                data.push(view.getInt16(p3Offset, true));
                p3Offset += 2;
            }
            dataPoint.data = data;
        } else if (type === 4) {
            const count = view.getUint8(p3Offset);
            p3Offset += 1;
            const polygons = [];
            for (let j = 0; j < count; j++) {
                polygons.push(view.getInt16(p3Offset + (2*j), true) / 2);
            }
            const color1 = view.getUint8(p3Offset+(2*count+2));
            const color2 = view.getUint8(p3Offset+(2*count+3));

            p3Offset += 2*count+4;
            dataPoint.data = { count, polygons, color1, color2 };
        } else if (type === 8) {
            const count = view.getUint8(p3Offset);
            p3Offset += 1;
            const polygons = [];
            const vScale = 256/200;
            for (let j = 0; j < count; j++) {
                const vertex_id = view.getUint16(p3Offset + (2*j*3), true) / 2;
                const u = view.getUint16(p3Offset + (2*j*3)+2, true) / 65535.0;
                const v = view.getUint16(p3Offset + (2*j*3)+4, true)*vScale / 65535.0;
                polygons.push({vertex_id, u, v});
            }

            p3Offset += (count + 1) * 3 * 2;
            dataPoint.data = { count, polygons };
        } else if (type === 10) {
            const wheelIndex = view.getUint16(p3Offset, true) / 2;
            p3Offset += 2;
            const axlePoint = view.getUint16(p3Offset, true);
            p3Offset += 2;
            const unknown2 = view.getUint16(p3Offset, true);
            p3Offset += 2;

            let wheelSprites = [];
            for (let j = 0; j < 9; ++j) {
                let sprite_height = view.getInt16(p3Offset, true);
                p3Offset += 2;
                let sprite_width = view.getInt16(p3Offset, true);
                p3Offset += 2;
                let sprite_uv = [];
                for (let k = 0; k < 4; ++k) {
                    const vScale = 256/200;
                    let u = view.getUint16(p3Offset, true) / 65535.0;
                    p3Offset += 2;
                    let v = view.getUint16(p3Offset, true)*vScale / 65535.0;
                    p3Offset += 2;
                    sprite_uv.push({u, v});
                }
                wheelSprites.push({sprite_height, sprite_width, sprite_uv});
            }
            dataPoint.data = {wheelIndex, axlePoint, unknown2, wheelSprites};
        } else {
            console.warn(`Unknown DataPoint3 type: ${type}`);
            break;
        }

        model_render_cmds.push(dataPoint);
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

function createTexturedSurface(vertices, uvs, indices, texture) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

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
        return model_points[1].p.clone();
    } else if (wheel.axlePoint === pointCount * 2 + 1 && model_points.length > 1) {
        return model_points[0].p.clone();
    }

    const center = model_points[wheel.wheelIndex].p;
    return center.clone().add(new THREE.Vector3(center.x < 0 ? -1 : 1, 0, 0));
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

            if (polygons.length < 3 || polygons.length > 5) {
                continue;
            }

            if (model_render_cmds[i].data.color1 == 0 || model_render_cmds[i].data.color2 == 0) {
                continue;
            }

            const color1 = getVec4FromPalette(model_render_cmds[i].data.color1);
            const color2 = getVec4FromPalette(model_render_cmds[i].data.color2);

            let geometry = null;
            if (polygons.length == 3) {
                const v0 = model_points[polygons[0]].p;
                const v1 = model_points[polygons[1]].p;
                const v2 = model_points[polygons[2]].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,
                ]);

                geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
                geometry.computeVertexNormals();
            }

            if (polygons.length == 4) {
                const v0 = model_points[polygons[0]].p;
                const v1 = model_points[polygons[1]].p;
                const v2 = model_points[polygons[2]].p;
                const v3 = model_points[polygons[3]].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,

                    v0.x , v0.y, v0.z,
                    v3.x , v3.y, v3.z,
                    v2.x , v2.y, v2.z,
                ]);

                geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
                geometry.computeVertexNormals();
            }

            if (polygons.length == 5) {
                const v0 = model_points[polygons[0]].p;
                const v1 = model_points[polygons[1]].p;
                const v2 = model_points[polygons[2]].p;
                const v3 = model_points[polygons[3]].p;
                const v4 = model_points[polygons[4]].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,

                    v0.x , v0.y, v0.z,
                    v4.x , v4.y, v4.z,
                    v2.x , v2.y, v2.z,

                    v4.x , v4.y, v4.z,
                    v3.x , v3.y, v3.z,
                    v2.x , v2.y, v2.z,
                ]);

                geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
                geometry.computeVertexNormals();
            }

            // TODO: checkerboard pattern using color1 and color2
            const material = new THREE.MeshBasicMaterial({
                color: new THREE.Color(color1.x, color1.y, color1.z),
                opacity: color1.w,
                transparent: true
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

            if (polygons.length < 3 || polygons.length > 5) {
                continue;
            }

            if (polygons.length == 3) {
                const v0 = model_points[polygons[0].vertex_id].p;
                const v1 = model_points[polygons[1].vertex_id].p;
                const v2 = model_points[polygons[2].vertex_id].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,
                ]);

                const uvs = new Float32Array([
                    polygons[2].u, polygons[2].v,
                    polygons[1].u, polygons[1].v,
                    polygons[0].u, polygons[0].v,
                ]);

                const indices = [
                    0, 1, 2
                ];

                const mesh = createTexturedSurface(vertices, uvs, indices, bodyTexture);
                carBody.add(mesh);
            }

            if (polygons.length == 4) {
                const v0 = model_points[polygons[0].vertex_id].p;
                const v1 = model_points[polygons[1].vertex_id].p;
                const v2 = model_points[polygons[2].vertex_id].p;
                const v3 = model_points[polygons[3].vertex_id].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,

                    v0.x , v0.y, v0.z,
                    v3.x , v3.y, v3.z,
                    v2.x , v2.y, v2.z,
                ]);

                const uvs = new Float32Array([
                    polygons[2].u, polygons[2].v,
                    polygons[1].u, polygons[1].v,
                    polygons[0].u, polygons[0].v,

                    polygons[0].u, polygons[0].v,
                    polygons[3].u, polygons[3].v,
                    polygons[2].u, polygons[2].v,
                ]);

                const indices = [
                    0, 1, 2,
                    3, 4, 5
                ];

                const mesh = createTexturedSurface(vertices, uvs, indices, bodyTexture);
                carBody.add(mesh);
            }

            if (polygons.length == 5) {
                const v0 = model_points[polygons[0].vertex_id].p;
                const v1 = model_points[polygons[1].vertex_id].p;
                const v2 = model_points[polygons[2].vertex_id].p;
                const v3 = model_points[polygons[3].vertex_id].p;
                const v4 = model_points[polygons[4].vertex_id].p;

                const vertices = new Float32Array([
                    v2.x , v2.y, v2.z,
                    v1.x , v1.y, v1.z,
                    v0.x , v0.y, v0.z,

                    v0.x , v0.y, v0.z,
                    v4.x , v4.y, v4.z,
                    v2.x , v2.y, v2.z,

                    v4.x , v4.y, v4.z,
                    v3.x , v3.y, v3.z,
                    v2.x , v2.y, v2.z,
                ]);

                const uvs = new Float32Array([
                    polygons[2].u, polygons[2].v,
                    polygons[1].u, polygons[1].v,
                    polygons[0].u, polygons[0].v,

                    polygons[0].u, polygons[0].v,
                    polygons[4].u, polygons[4].v,
                    polygons[2].u, polygons[2].v,

                    polygons[4].u, polygons[4].v,
                    polygons[3].u, polygons[3].v,
                    polygons[2].u, polygons[2].v,
                ]);

                const indices = [
                    0, 1, 2,
                    3, 4, 5,
                    6, 7, 8
                ];

                const mesh = createTexturedSurface(vertices, uvs, indices, bodyTexture);
                carBody.add(mesh);
            }
        }
    }
    
    if (wheelStyle == "textured") {
        for (const command of model_render_cmds) {
            if (command.type !== 10) {
                continue;
            }

            const wheel = command.data;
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
        const dx = axleEndNdc.x - axleStartNdc.x;
        // NDC y is up; the source renderer measures screen y down.
        const dy = axleStartNdc.y - axleEndNdc.y;
        const angle = Math.atan2(dx, dy);

        cameraRight.set(1, 0, 0).applyQuaternion(cameraLocalQuat);
        cameraRight.addScaledVector(camDir, -cameraRight.dot(camDir)).normalize();
        if (cameraRight.lengthSq() < 1e-8) {
            cameraUp.set(0, 1, 0).applyQuaternion(cameraLocalQuat);
            cameraRight.crossVectors(cameraUp, camDir).normalize();
        }
        cameraUp.crossVectors(camDir, cameraRight).normalize();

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
