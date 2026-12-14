import type { GraphNavigation } from '../types/ui';
import { CommunityDirectory, Icon } from './ExplorerTools';
import { MotionRaster } from '../rendering/MotionRaster';
import * as THREE from 'three';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { GraphData } from '../types/graph';
import {
    InstancedNodeRenderer,
    type NodeData,
} from '../rendering/InstancedNodeRenderer';
import { LinkRenderer } from '../rendering/LinkRenderer';
import {
    ForceSimulation,
    type PhysicsConfig,
} from '../rendering/ForceSimulation';
import { SDFTextRenderer, type LabelData } from '../rendering/SDFTextRenderer';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { detectWebGLSupport } from '../utils/webglDetect';
import { AdaptiveLODManager, LODTier } from '../utils/levelOfDetail';
import LoadingSkeleton from './LoadingSkeleton';
import { publishedCommunityNumericID } from '../utils/publishedCommunities';
import PerformanceHUD from './PerformanceHUD';
import Minimap from './Minimap';
import { DEFAULT_LOD_CONFIG } from '../utils/levelOfDetail';
import { useTheme } from '../contexts/ThemeContext';
import { useMobileDetect, getMobileGraphConfig } from '../hooks/useMobileDetect';
import type { SpatialScene } from '../data/SpatialSceneClient';
import { useSpatialWorldClient } from '../contexts/spatialWorld';
import { DEFAULT_CAMERA_POSE, poseForTarget, prefersReducedMotion } from '../navigation/SpatialNavigation';
import { landmarkBodyScale } from '../rendering/landmarkScale';
import { filterLinkedOnly } from '../rendering/linkedOnlyFilter';

/** Revision-pinned WebGL explorer with bounded, camera-driven region loads. */
type Filters = {
    subreddit: boolean;
    user: boolean;
    post: boolean;
    comment: boolean;
};

interface Props {
    advanced?: boolean;
    onToggleLabels?: () => void;
    filters: Filters;
    minDegree?: number;
    maxDegree?: number;
    linkOpacity: number;
    nodeRelSize: number;
    physics?: PhysicsConfig;
    focusNodeId?: string;
    selectedId?: string;
    onNodeSelect?: (id?: string, name?: string) => void;
    navigationRef?: React.Ref<GraphNavigation>;
    onInspectNode?: (id: string) => void;
    showLabels?: boolean;
    communityResult?: {
        nodeCommunities: Map<string, number>;
        communities: Array<{ id: number; color: string }>;
    } | null;
    usePrecomputedLayout?: boolean;
    initialCamera?: { x: number; y: number; z: number };
    onCameraChange?: (camera: { x: number; y: number; z: number }) => void;
    sizeAttenuation?: boolean;
    enableAdaptiveLOD?: boolean;
    lodConfig?: {
        fpsDowngradeThreshold?: number;
        fpsUpgradeThreshold?: number;
        enableAdaptiveLOD?: boolean;
    };
    onLODTierChange?: (tier: number) => void;
}

/**
 * Distance multiplier when travelling to one node. The pose helper's default
 * fits the body to the viewport, which leaves the selected sphere covering
 * three quarters of the screen height and nothing of its neighbourhood; four
 * times that distance shows the body at about a quarter of the height.
 */
const TRAVEL_FRAMING_MARGIN = 4;

/**
 * How far past the overview's fit distance the camera may dolly out. Beyond
 * this the landmarks are a few pixels across and nothing is legible, while
 * the fixed clip planes used to cut the whole world off at twelve times the
 * fit distance.
 */
const OVERVIEW_MAX_DISTANCE_FACTOR = 3;

/**
 * Keep the clip planes around the camera's working distance. The planes are
 * chosen when a scene is framed; without following the camera they clip the
 * world when the user dollies far out of a small scene.
 */
function fitClipPlanes(camera: THREE.PerspectiveCamera, distance: number): void {
    const near = Math.max(0.1, distance / 1000);
    const far = Math.max(10000, distance * 12);
    if (far > camera.far || far < camera.far / 4 || near < camera.near / 2 || near > camera.near * 2) {
        camera.near = near;
        camera.far = far;
        camera.updateProjectionMatrix();
    }
}

/**
 * Place the camera so every finite point is in view, looking at the
 * bounding sphere's centre. Returns that sphere and the camera's distance
 * from its centre, or null without points.
 */
function frameCameraOnNodes(
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    nodes: ReadonlyArray<{ x?: number; y?: number; z?: number }>,
): { sphere: THREE.Sphere; distance: number } | null {
    const bounds = new THREE.Box3();
    const point = new THREE.Vector3();
    for (const { x, y, z } of nodes) {
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            bounds.expandByPoint(point.set(x!, y!, z!));
        }
    }
    if (bounds.isEmpty()) return null;
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const direction = new THREE.Vector3(0.28, 0.18, 1).normalize();
    // Fit the projected extent in both axes. A sphere around a sparse
    // bounding box leaves most of the viewport empty on wide screens.
    const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right);
    const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    let distance = 160;
    for (const { x, y, z } of nodes) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        point.set(x!, y!, z!).sub(sphere.center);
        const extent = Math.max(Math.abs(point.dot(right)) / camera.aspect, Math.abs(point.dot(up)));
        distance = Math.max(distance, point.dot(direction) + extent * 1.36 / tangent);
    }
    camera.position.copy(sphere.center).addScaledVector(direction, distance);
    camera.near = Math.max(0.1, distance / 1000);
    camera.far = Math.max(10000, distance * 12);
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.update();
    return { sphere, distance };
}

export default function Graph3DInstanced(props: Props) {
    const {
        filters,
        minDegree,
        maxDegree,
        linkOpacity,
        nodeRelSize,
        physics,
        focusNodeId,
        selectedId,
        onNodeSelect,
        onInspectNode,
        showLabels,
        communityResult,
        usePrecomputedLayout,
        initialCamera,
        onCameraChange,
        sizeAttenuation = true,
        enableAdaptiveLOD = true,
        lodConfig,
        onLODTierChange,
    } = props;

    const { theme } = useTheme();
    const spatialWorldClient = useSpatialWorldClient();
    
    // Mobile detection
    const { isMobile, isTablet, isTouchDevice } = useMobileDetect();
    const mobileConfig = useMemo(
        () => getMobileGraphConfig(isMobile, isTablet),
        [isMobile, isTablet]
    );

    // State
    const [graphData, setGraphData] = useState<GraphData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [initialLoadComplete, setInitialLoadComplete] = useState(false);
    const [webglSupported] = useState(() => detectWebGLSupport());
    const [onlyLinked, setOnlyLinked] = useState(true);
    const [currentLODTier, setCurrentLODTier] = useState<LODTier>(() => {
        // Use mobile-optimized default LOD tier on mobile devices
        return isMobile || isTablet ? LODTier.MEDIUM : LODTier.HIGH;
    });
    const [currentCamera, setCurrentCamera] = useState<{ x: number; y: number; z: number } | undefined>();
    const [currentCameraTarget, setCurrentCameraTarget] = useState<{ x: number; y: number; z: number } | undefined>();
    const [scene, setScene] = useState<SpatialScene | null>(null);

    // Refs for Three.js objects
    const containerRef = useRef<HTMLDivElement>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const motionRaster = useRef<MotionRaster | null>(null);
    const adaptive = useRef(true);
    const attenuation = useRef(sizeAttenuation);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const nodeRendererRef = useRef<InstancedNodeRenderer | null>(null);
    const linkRendererRef = useRef<LinkRenderer | null>(null);
    const simulationRef = useRef<ForceSimulation | null>(null);
    const labelRendererRef = useRef<SDFTextRenderer | null>(null);
    const raycasterRef = useRef<THREE.Raycaster>(new THREE.Raycaster());
    const mouseRef = useRef<THREE.Vector2>(new THREE.Vector2());
    const [previewId, setPreviewId] = useState<string | null>(null);
    const tooltip = useRef<HTMLDivElement>(null);
    const overviewCache = useRef<SpatialScene | null>(null);
    const [homeVersion, setHomeVersion] = useState(0);
    const keyboardNodeIndexRef = useRef(0);
    const showLabelsRef = useRef<boolean>(false);
    const loadedFocusRef = useRef<string | null>(null);
    const labelSetRef = useRef<Set<string>>(new Set());
    const lastFrameTimeRef = useRef<number>(performance.now());
    const lastEmittedTierRef = useRef<LODTier>(currentLODTier);
    const lastFramedRevisionRef = useRef<string | null>(null);
    const overviewFit = useRef(0);
    const overviewRadiusRef = useRef<number | null>(null);
    const lastRegionSignatureRef = useRef<string | null>(null);
    const regionAbortRef = useRef<AbortController | null>(null);
    // True while the resident scene came from a camera region request.
    const cameraRegionRef = useRef(false);
    // Frames are drawn on demand. Effects that change the scene set this; the
    // loop also draws while the camera moves or a LOD transition blends.
    const invalidate = useRef<() => void>(() => {});
    const travelFrame = useRef(0);
    const flyTo = useCallback((position: THREE.Vector3, target: THREE.Vector3) => {
        const camera = cameraRef.current;
        const controls = controlsRef.current;
        if (!camera || !controls) return;
        cancelAnimationFrame(travelFrame.current);
        const from = camera.position.clone();
        const origin = controls.target.clone();
        const started = performance.now();
        const duration = prefersReducedMotion() ? 0 : 650;
        const step = (now: number) => {
            const t = duration ? Math.min(1, (now - started) / duration) : 1;
            const eased = t * t * (3 - 2 * t);
            camera.position.lerpVectors(from, position, eased);
            controls.target.lerpVectors(origin, target, eased);
            controls.update();
            invalidate.current();
            if (t < 1) travelFrame.current = requestAnimationFrame(step);
        };
        step(started);
    }, []);
    const linkOpacityRef = useRef(linkOpacity);
    // A community scene that should be framed as a whole once it is resident.
    const frameSceneRef = useRef<SpatialScene | null>(null);
    const requestRegionRef = useRef<(camera: THREE.PerspectiveCamera, controls: OrbitControls) => void>(() => undefined);
    const sceneClientRef = useRef(spatialWorldClient);
    const onCameraChangeRef = useRef(onCameraChange);
    const onLODTierChangeRef = useRef(onLODTierChange);

    useEffect(() => { onCameraChangeRef.current = onCameraChange; }, [onCameraChange]);
    useEffect(() => { onLODTierChangeRef.current = onLODTierChange; }, [onLODTierChange]);

    // Camera-driven discovery is the seam between the complete catalog and the
    // bounded GPU scene. A settled, meaningfully zoomed-in camera asks for the
    // visible spatial volume; the browser never downloads the full corpus.
    requestRegionRef.current = (camera, controls) => {
        if (!scene?.revision || !scene.catalog || focusNodeId || selectedId) return;
        const overviewRadius = overviewRadiusRef.current;
        const distance = camera.position.distanceTo(controls.target);
        if (!overviewRadius) return;
        if (distance >= overviewFit.current * .65) {
            // Travelling back out of a camera region returns to the landmark
            // overview; the camera stays where the user left it.
            lastRegionSignatureRef.current = null;
            if (regionAbortRef.current) {
                regionAbortRef.current.abort();
                regionAbortRef.current = null;
                setLoading(false);
            }
            if (cameraRegionRef.current) {
                cameraRegionRef.current = false;
                restoreOverview();
            }
            return;
        }

        const halfExtent = Math.max(20, distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.9);
        const quantum = Math.max(5, halfExtent / 4);
        const lod = distance < overviewRadius * .35 ? 'inspect' : 'medium';
        const signature = lod + ':' + [controls.target.x, controls.target.y, controls.target.z]
            .map(value => Math.round(value / quantum))
            .concat(Math.round(4 * Math.log2(halfExtent))).join(':');
        if (signature === lastRegionSignatureRef.current) return;
        lastRegionSignatureRef.current = signature;

        regionAbortRef.current?.abort();
        const controller = new AbortController();
        regionAbortRef.current = controller;
        const target = controls.target;
        setLoading(true);
        sceneClientRef.current.region({
            xMin: target.x - halfExtent,
            xMax: target.x + halfExtent,
            yMin: target.y - halfExtent,
            yMax: target.y + halfExtent,
            zMin: target.z - halfExtent,
            zMax: target.z + halfExtent,
        }, controller.signal, lod)
            .then(spatialScene => {
                if (controller.signal.aborted || !spatialScene.nodes.length) return;
                setPreviewId(null);
                setError(null);
                cameraRegionRef.current = true;
                setScene(spatialScene);
                setGraphData({ nodes: spatialScene.nodes, links: spatialScene.links });
            })
            .catch(error => {
                if (!controller.signal.aborted && (error as Error).name !== 'AbortError') {
                    lastRegionSignatureRef.current = null;
                    setError((error as Error).message);
                }
            })
            .finally(() => {
                if (regionAbortRef.current === controller) regionAbortRef.current = null;
                if (!controller.signal.aborted) setLoading(false);
            });
    };

    // Use mobile-optimized limits or environment variables
    const MAX_RENDER_NODES = useMemo(() => {
        // Check environment variable first
        const raw = import.meta.env?.VITE_MAX_RENDER_NODES as unknown as
            | string
            | number
            | undefined;
        const envValue = typeof raw === 'string' ? parseInt(raw) : Number(raw);
        if (Number.isFinite(envValue) && (envValue as number) > 0) {
            return envValue as number;
        }
        // Fall back to mobile-optimized defaults
        return mobileConfig.maxRenderNodes;
    }, [mobileConfig.maxRenderNodes]);

    const MAX_RENDER_LINKS = useMemo(() => {
        // Check environment variable first
        const raw = import.meta.env?.VITE_MAX_RENDER_LINKS as unknown as
            | string
            | number
            | undefined;
        const envValue = typeof raw === 'string' ? parseInt(raw) : Number(raw);
        if (Number.isFinite(envValue) && (envValue as number) > 0) {
            return envValue as number;
        }
        // Fall back to mobile-optimized defaults
        return mobileConfig.maxRenderLinks;
    }, [mobileConfig.maxRenderLinks]);

    // Keep the complete bounded response resident. Filters are local and
    // changing one must never send the camera back to the overview.
    const overviewRequest = useRef<AbortController | null>(null);
    const load = useCallback(async () => {
        regionAbortRef.current?.abort();
        overviewRequest.current?.abort();
        const controller = new AbortController();
        overviewRequest.current = controller;
        const { signal } = controller;
        setLoading(true);
        setError(null);
        try {
            const spatialScene = await sceneClientRef.current.overview(signal);
            if (signal.aborted) return;
            const data = { nodes: spatialScene.nodes, links: spatialScene.links };
            lastRegionSignatureRef.current = null;
            cameraRegionRef.current = false;
            overviewCache.current = spatialScene;
            setScene(spatialScene);
            setGraphData(data);
            setInitialLoadComplete(true);
        } catch (err) {
            if ((err as { name?: string })?.name === 'AbortError') return;
            setError((err as Error).message);
            setGraphData(null);
        } finally {
            if (!signal.aborted) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        void load();
        return () => {
            overviewRequest.current?.abort();
            regionAbortRef.current?.abort();
        };
    }, [load]);

    function restoreOverview() {
        const cached = overviewCache.current;
        if (!cached || cached.revision !== scene?.revision) return void load();
        regionAbortRef.current?.abort();
        cameraRegionRef.current = false;
        lastRegionSignatureRef.current = null;
        setLoading(false);
        setError(null);
        setScene(cached);
        setGraphData(previous => previous?.nodes === cached.nodes ? previous : { nodes: cached.nodes, links: cached.links });
    }

    async function loadMore() {
        if (!scene || loading || !scene.continuation) return;
        regionAbortRef.current?.abort();
        const controller = new AbortController();
        regionAbortRef.current = controller;
        setLoading(true);
        try {
            const next = await sceneClientRef.current.expandRegion(scene, MAX_RENDER_NODES, controller.signal);
            if (controller.signal.aborted) return;
            setScene(next);
            setGraphData({ nodes: next.nodes, links: next.links });
            setError(null);
        } catch (err) {
            if (!controller.signal.aborted && (err as Error).name !== 'AbortError') setError((err as Error).message);
        } finally {
            if (regionAbortRef.current === controller) {
                regionAbortRef.current = null;
                setLoading(false);
            }
        }
    }

    function home() {
        cancelAnimationFrame(travelFrame.current);
        onNodeSelect?.(undefined);
        setPreviewId(null);
        loadedFocusRef.current = null;
        lastFramedRevisionRef.current = null;
        restoreOverview();
        setHomeVersion(v => v + 1);
    }

    function zoom(factor: number) {
        const camera = cameraRef.current;
        const controls = controlsRef.current;
        if (!camera || !controls) return;
        cancelAnimationFrame(travelFrame.current);
        camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
        controls.update();
        invalidate.current();
        requestRegionRef.current(camera, controls);
    }

    // Approaching a landmark or search result replaces the far overview with
    // its revision-pinned selectable neighborhood. Full-corpus entities do not
    // need to be resident before search-to-flight can reach them.
    useEffect(() => {
        if (!focusNodeId) {
            loadedFocusRef.current = null;
            return;
        }
        if (loadedFocusRef.current === focusNodeId || !initialLoadComplete) return;
        if (regionAbortRef.current) {
            regionAbortRef.current.abort();
            setLoading(false);
        }
        lastRegionSignatureRef.current = null;
        if (!focusNodeId.startsWith('c:') && graphData?.nodes.some(node => node.id === focusNodeId)) return;
        const controller = new AbortController();
        setLoading(true);
        const request = focusNodeId.startsWith('c:')
            ? sceneClientRef.current.community(focusNodeId, 'near', controller.signal)
            : sceneClientRef.current.entity(focusNodeId, controller.signal);
        request
            .then(spatialScene => {
                if (controller.signal.aborted) return;
                loadedFocusRef.current = focusNodeId;
                cameraRegionRef.current = false;
                // A community scene holds the landmark's members, not the
                // landmark itself, so there is no single node to fly to.
                frameSceneRef.current = focusNodeId.startsWith('c:') ? spatialScene : null;
                setScene(spatialScene);
                setGraphData({ nodes: spatialScene.nodes, links: spatialScene.links });
            })
            .catch(error => {
                if ((error as { name?: string }).name !== 'AbortError') setError((error as Error).message);
            })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => {
            controller.abort();
            setLoading(false);
        };
    }, [focusNodeId, graphData?.nodes, initialLoadComplete]);

    const quality = useMemo(() => new AdaptiveLODManager(), []);
    useEffect(() => {
        adaptive.current = enableAdaptiveLOD && (lodConfig?.enableAdaptiveLOD ?? true);
        if (!adaptive.current) quality.reset();
        quality.setConfig({
            enableAdaptiveLOD: enableAdaptiveLOD && (lodConfig?.enableAdaptiveLOD ?? true),
            fpsDowngradeThreshold: lodConfig?.fpsDowngradeThreshold ?? 48,
            fpsUpgradeThreshold: lodConfig?.fpsUpgradeThreshold ?? 57,
        });
        invalidate.current();
    }, [enableAdaptiveLOD, lodConfig, quality]);

    // Initialize Three.js scene
    useEffect(() => {
        const container = containerRef.current;
        if (!container || !webglSupported) return;

        // Create scene
        const scene = new THREE.Scene();

        sceneRef.current = scene;

        // Create camera
        const camera = new THREE.PerspectiveCamera(
            75,
            container.clientWidth / container.clientHeight,
            0.1,
            10000,
        );
        camera.position.set(DEFAULT_CAMERA_POSE.x, DEFAULT_CAMERA_POSE.y, DEFAULT_CAMERA_POSE.z);
        cameraRef.current = camera;

        // Create renderer
        const renderer = new THREE.WebGLRenderer({
            antialias: false,
            alpha: true,
            powerPreference: 'high-performance',
            // Frames are drawn on demand, so the last frame must stay in the
            // drawing buffer for screenshots, toDataURL and readPixels between
            // draws. The copy this costs happens only when a frame is drawn.
            preserveDrawingBuffer: true,
        });
        renderer.setSize(
            container.clientWidth,
            container.clientHeight,
        );
        // Use mobile-optimized pixel ratio
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobileConfig.pixelRatio));
        container.appendChild(renderer.domElement);
        rendererRef.current = renderer;
        const gl = renderer.getContext();
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        const software = debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
        const raster = software ? new MotionRaster(container) : null;
        motionRaster.current = raster;
        let settleTimer = 0;

        // Create controls with touch support
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.05;
        
        // Enable touch gestures for mobile devices
        if (isTouchDevice) {
            // Touch gestures configuration
            controls.touches = {
                ONE: THREE.TOUCH.ROTATE,      // One finger: rotate camera
                TWO: THREE.TOUCH.DOLLY_PAN,   // Two fingers: pinch-to-zoom and pan
            };
            // Adjust rotation speed for touch
            controls.rotateSpeed = 0.7;
            // Adjust pan speed for touch
            controls.panSpeed = 0.7;
            // Adjust zoom speed for pinch gesture
            controls.zoomSpeed = 1.2;
        }
        
        controlsRef.current = controls;
        const handleControlsEnd = () => requestRegionRef.current(camera, controls);
        controls.addEventListener('end', handleControlsEnd);

        // The camera pose of the last drawn frame. A frame is worth drawing
        // when the pose has moved by at least a quarter of a pixel on screen;
        // OrbitControls' own change test is 1e-6 world units, which in a
        // ±100,000-unit world keeps a damping tail drawing invisible motion
        // for seconds. This also covers input OrbitControls applies inside
        // its own handlers, which update() alone would not report.
        const lastDrawnPosition = new THREE.Vector3(NaN, NaN, NaN);
        const lastDrawnTarget = new THREE.Vector3();
        const lastDrawnQuaternion = new THREE.Quaternion();
        const cameraMovedOnScreen = (): boolean => {
            if (Number.isNaN(lastDrawnPosition.x)) return true;
            const height = Math.max(1, container.clientHeight);
            const distance = Math.max(1e-6, camera.position.distanceTo(controls.target));
            const pixelsPerUnit = height / (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
            const translation = (camera.position.distanceTo(lastDrawnPosition) + controls.target.distanceTo(lastDrawnTarget)) * pixelsPerUnit;
            const angle = 2 * Math.acos(Math.min(1, Math.abs(camera.quaternion.dot(lastDrawnQuaternion))));
            const rotation = angle * (height / THREE.MathUtils.degToRad(camera.fov));
            return translation + rotation > 0.25;
        };
        const rememberDrawnPose = () => {
            lastDrawnPosition.copy(camera.position);
            lastDrawnTarget.copy(controls.target);
            lastDrawnQuaternion.copy(camera.quaternion);
        };

        // Add lights
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
        scene.add(ambientLight);

        const directionalLight = new THREE.DirectionalLight(0xffffff, 0.4);
        directionalLight.position.set(1, 1, 1);
        scene.add(directionalLight);

        // Create node renderer
        const nodeRenderer = new InstancedNodeRenderer(scene, {
            maxNodes: MAX_RENDER_NODES,
            nodeRelSize,
            sizeAttenuation,
        });
        nodeRendererRef.current = nodeRenderer;
        
        // Set camera reference for distance-based scaling
        nodeRenderer.setCamera(camera);

        // Create link renderer with initial opacity
        const linkRenderer = new LinkRenderer(scene, {
            maxLinks: MAX_RENDER_LINKS,
            color: 0xa1c6dd,
            opacity: linkOpacity,
        });
        linkRendererRef.current = linkRenderer;

        // Create SDF text label renderer
        const labelRenderer = new SDFTextRenderer(scene, {
            maxLabels: DEFAULT_LOD_CONFIG.maxLabels,
            fontSize: 8,
            onSync: () => { invalidate.current(); },
        });
        labelRenderer.setViewportHeight(container.clientHeight);
        nodeRenderer.setViewportHeight(renderer.domElement.height);
        labelRendererRef.current = labelRenderer;

        // Initialize LOD manager
        const lodManager = quality;
        // Set initial camera if provided
        if (initialCamera) {
            camera.position.set(
                initialCamera.x,
                initialCamera.y,
                initialCamera.z,
            );
        } else {
            controls.target.set(DEFAULT_CAMERA_POSE.targetX, DEFAULT_CAMERA_POSE.targetY, DEFAULT_CAMERA_POSE.targetZ);
        }

        let lastLinkOpacity = NaN;
        let lastTier: LODTier | null = null;
        let movingStreak = 0;

        let dirtyScene = true;
        let animationId = 0;
        let updatingControls = false;
        let snapshotPending = false;
        let lastSnapshot = -Infinity;
        const wake = () => {
            if (!animationId && !updatingControls) animationId = requestAnimationFrame(animate);
        };
        invalidate.current = () => {
            dirtyScene = true;
            wake();
        };
        const animate = (now: number) => {
            animationId = 0;
            updatingControls = true;
            controls.update();
            updatingControls = false;
            const cameraMoved = cameraMovedOnScreen();
            movingStreak = cameraMoved ? movingStreak + 1 : 0;

            // Adaptive LOD judges sustained camera motion only. A still scene
            // costs nothing however large it is, and a one-off scene update is
            // not interaction, so neither may push the tier up or down.
            if (movingStreak >= 2 && (!raster || raster.canvas.hidden)) {
                const delta = now - lastFrameTimeRef.current;
                if (delta > 0) lodManager.recordFrame(1000 / delta);
            }
            if ((movingStreak >= 2 && (!raster || raster.canvas.hidden)) || lodManager.isInTransition()) {
                lodManager.update(now);
            }
            const lodParams = lodManager.getRenderingParams(now);

            // Update LOD tier state if changed (use ref to avoid stale closure)
            if (lodParams.tier !== lastEmittedTierRef.current) {
                lastEmittedTierRef.current = lodParams.tier;
                setCurrentLODTier(lodParams.tier);
                onLODTierChangeRef.current?.(lodParams.tier);
            }

            if (cameraMoved || lodManager.isInTransition()) wake();
            let dirty = cameraMoved || dirtyScene;

            // Link opacity follows the slider and the LOD tier; a tier
            // transition blends it over a few frames.
            const targetLinkOpacity = lodParams.showLinks
                ? linkOpacityRef.current * lodParams.linkOpacityMultiplier
                : 0;
            if (targetLinkOpacity !== lastLinkOpacity) {
                lastLinkOpacity = targetLinkOpacity;
                linkRenderer.setOpacity(targetLinkOpacity);
                dirty = true;
            }
            if (lodParams.tier !== lastTier) {
                const scale = lodParams.tier >= LODTier.HIGH ? 1 : lodParams.tier === LODTier.MEDIUM ? .85 : .65;
                const ratio = Math.min(window.devicePixelRatio, mobileConfig.pixelRatio) * scale;
                if (renderer.getPixelRatio() !== ratio) {
                    renderer.setPixelRatio(ratio);
                    nodeRenderer.setViewportHeight(renderer.domElement.height);
                }
                lastTier = lodParams.tier;
                dirty = true;
            }

            // Publish a trailing snapshot once damping settles, even after a short gesture.
            if (cameraMoved) snapshotPending = true;
            if (snapshotPending && (!cameraMoved || now - lastSnapshot >= 500)) {
                snapshotPending = false;
                lastSnapshot = now;
                const { x, y, z } = camera.position;
                setCurrentCamera({ x, y, z });
                onCameraChangeRef.current?.({ x, y, z });
                setCurrentCameraTarget({ x: controls.target.x, y: controls.target.y, z: controls.target.z });
            }
            if (!dirty) return;
            dirtyScene = false;
            lastFrameTimeRef.current = now;
            rememberDrawnPose();
            fitClipPlanes(camera, camera.position.distanceTo(controls.target));
            camera.updateMatrixWorld();

            // Leave the detailed frame in place on initial load. A short
            // debounce prevents toggling surfaces between wheel events.
            if (raster && adaptive.current && cameraMoved && movingStreak >= 2 &&
                raster.render(camera, container.clientWidth, container.clientHeight, attenuation.current)) {
                clearTimeout(settleTimer);
                settleTimer = window.setTimeout(() => {
                    // Software motion timing must not permanently hide labels at rest.
                    lodManager.reset();
                    raster.canvas.hidden = true;
                    invalidate.current();
                }, 90);
                return;
            }
            if (raster && !raster.canvas.hidden && !cameraMoved && adaptive.current) return;
            if (raster && !raster.canvas.hidden) {
                clearTimeout(settleTimer);
                raster.canvas.hidden = true;
            }

            // Update label visibility, screen size and billboard orientation.
            // Labels keep a constant size on screen, so distance no longer
            // decides whether they are legible; the top-priority set and the
            // overlap test decide what is shown.
            if (labelRendererRef.current && showLabelsRef.current && labelSetRef.current.size > 0) {
                labelRendererRef.current.updateVisibility(camera, labelSetRef.current);
                labelRendererRef.current.updateBillboard(camera);
            }

            renderer.render(scene, camera);
        };
        const stopTravel = () => cancelAnimationFrame(travelFrame.current);
        controls.addEventListener('start', stopTravel);
        controls.addEventListener('change', wake);
        wake();

        // Handle resize
        const handleResize = () => {
            camera.aspect =
                container.clientWidth / container.clientHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(
                container.clientWidth,
                container.clientHeight,
            );
            labelRenderer.setViewportHeight(container.clientHeight);
            nodeRenderer.setViewportHeight(renderer.domElement.height);
            invalidate.current();
        };
        window.addEventListener('resize', handleResize);

        // Cleanup
        return () => {
            window.removeEventListener('resize', handleResize);
            clearTimeout(settleTimer);
            raster?.canvas.remove();
            motionRaster.current = null;
            stopTravel();
            lastFramedRevisionRef.current = null;
            invalidate.current = () => {};
            cancelAnimationFrame(animationId);
            controls.removeEventListener('start', stopTravel);
            controls.removeEventListener('change', wake);
            controls.removeEventListener('end', handleControlsEnd);
            controls.dispose();
            renderer.dispose();
            nodeRenderer.dispose();
            linkRenderer.dispose();
            
            // Dispose label renderer
            if (labelRendererRef.current) {
                labelRendererRef.current.dispose();
                labelRendererRef.current = null;
            }
            
            if (container && renderer.domElement.parentNode === container) {
                container.removeChild(renderer.domElement);
            }
        };
    // Renderer identity follows the canvas/device lifecycle. Live visual values
    // are applied through focused effects below; rebuilding here would clear
    // instance data and recreate the camera on every telemetry update. The
    // container stays mounted through the initial load, so one renderer serves
    // the whole session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        webglSupported,
        MAX_RENDER_NODES,
        MAX_RENDER_LINKS,
        // Note: mobileConfig.pixelRatio and isTouchDevice are now stable after first render
        // since useMobileDetect computes them synchronously, so they won't trigger re-renders
        mobileConfig.pixelRatio,
        isTouchDevice,
    ]);

    // Process graph data with filters
    const baseGraph = useMemo(() => {
        if (!graphData) return { nodes: [], links: [] };

        const allowed = new Set(
            Object.entries(filters)
                .filter(([, v]) => v)
                .map(([k]) => k),
        );

        // Quality transitions adjust labels and links. Keep navigable entities
        // stable during movement, including regions containing only users.
        let nodes = graphData.nodes.filter(n =>
            n.type === 'community' || !n.type || allowed.has(n.type),
        );
        let links = graphData.links;

        // Apply degree filters if specified
        if (minDegree !== undefined || maxDegree !== undefined) {
            const degreeMap = new Map<string, number>();
            for (const link of links) {
                degreeMap.set(
                    link.source,
                    (degreeMap.get(link.source) || 0) + 1,
                );
                degreeMap.set(
                    link.target,
                    (degreeMap.get(link.target) || 0) + 1,
                );
            }

            nodes = nodes.filter(n => {
                const degree = degreeMap.get(n.id) || 0;
                if (minDegree !== undefined && degree < minDegree) return false;
                if (maxDegree !== undefined && degree > maxDegree) return false;
                return true;
            });
        }

        if (!links.length) return {
            nodes: nodes.length > MAX_RENDER_NODES ? nodes.slice(0, MAX_RENDER_NODES) : nodes,
            links,
        };
        const nodeIds = new Set(nodes.map(n => n.id));
        links = links.filter(
            l => nodeIds.has(l.source) && nodeIds.has(l.target),
        );

        // "Linked only" hides isolated nodes in a scene that carries links,
        // except community landmarks, which the overview's link budget leaves
        // isolated by design. See filterLinkedOnly for the rules.
        if (onlyLinked) {
            nodes = filterLinkedOnly(nodes, links, graphData.links.length > 0);
        }

        // Limit to max nodes/links
        if (
            nodes.length > MAX_RENDER_NODES ||
            links.length > MAX_RENDER_LINKS
        ) {
            // Simple truncation for now (could be improved with weighting)
            nodes = nodes.slice(0, MAX_RENDER_NODES);
            const nodeIdSet = new Set(nodes.map(n => n.id));
            links = links
                .filter(l => nodeIdSet.has(l.source) && nodeIdSet.has(l.target))
                .slice(0, MAX_RENDER_LINKS);
        }

        return { nodes, links };
    }, [graphData, filters, minDegree, maxDegree, onlyLinked, MAX_RENDER_NODES, MAX_RENDER_LINKS]);

    const resident = useMemo(() => new Map(baseGraph.nodes.map(node => [node.id, node])), [baseGraph]);
    // An ordinary selection keeps the exact same graph and GPU buffers.
    const filtered = useMemo(() => {
        if (!selectedId || !graphData || resident.has(selectedId)) return baseGraph;
        const selected = graphData.nodes.find(node => node.id === selectedId);
        if (!selected) return baseGraph;
        const pinned = graphData.links.filter(link =>
            (link.source === selectedId && resident.has(link.target)) ||
            (link.target === selectedId && resident.has(link.source)));
        return { nodes: [selected, ...baseGraph.nodes], links: [...baseGraph.links, ...pinned] };
    }, [baseGraph, resident, graphData, selectedId]);

    useImperativeHandle(props.navigationRef, () => ({
        fit() {
            if (!cameraRef.current || !controlsRef.current) return;
            cancelAnimationFrame(travelFrame.current);
            frameCameraOnNodes(cameraRef.current, controlsRef.current, filtered.nodes);
            invalidate.current();
        },
        reset: home,
    }));

    // Frame each published overview once. Persisted worlds can have very
    // different coordinate extents, so a fixed origin-facing camera is not a
    // meaningful default and was a major source of apparently blank scenes.
    useEffect(() => {
        if (!scene?.revision || scene.source !== 'overview' || !cameraRef.current || !controlsRef.current || !filtered.nodes.length) return;
        if (lastFramedRevisionRef.current === scene.revision) return;
        const communities = filtered.nodes.filter(node => node.type === 'community');
        const subreddits = filtered.nodes.filter(node => node.type === 'subreddit');
        const landmarks = communities.length ? communities : subreddits.length ? subreddits : filtered.nodes;
        const framed = frameCameraOnNodes(cameraRef.current, controlsRef.current, landmarks);
        if (!framed) return;
        overviewFit.current = framed.distance;
        overviewRadiusRef.current = framed.sphere.radius;
        controlsRef.current.maxDistance = framed.distance * OVERVIEW_MAX_DISTANCE_FACTOR;
        lastFramedRevisionRef.current = scene.revision;
        invalidate.current();
    }, [scene, filtered.nodes, homeVersion]);

    // Travel to a selected community: frame its whole resident neighbourhood,
    // because the landmark node itself is not part of that scene.
    useEffect(() => {
        if (!scene || frameSceneRef.current !== scene || !cameraRef.current || !controlsRef.current) return;
        cancelAnimationFrame(travelFrame.current);
        frameSceneRef.current = null;
        if (frameCameraOnNodes(cameraRef.current, controlsRef.current, scene.nodes)) invalidate.current();
    }, [scene]);

    // Build degree map for label selection
    const degreeMap = useMemo(() => {
        const map = new Map<string, number>();
        for (const link of filtered.links) {
            map.set(link.source, (map.get(link.source) || 0) + 1);
            map.set(link.target, (map.get(link.target) || 0) + 1);
        }
        return map;
    }, [filtered.links]);

    // Choose nodes to label (top-N by weight, including far-view landmarks)
    const rankedLabels = useMemo(() => {
        if (!showLabels) return [];
        
        // Maintain a bounded leaderboard instead of sorting the entire catalog.
        const preferred: { id: string; w: number }[] = [];
        const limit = DEFAULT_LOD_CONFIG.maxLabels;
        for (const n of filtered.nodes) {
            if (n.type !== 'community' && n.type !== 'subreddit' && n.type !== 'user') continue;
            const w = Math.max(n.val ?? 0, degreeMap.get(n.id) ?? 0);
            if (preferred.length === limit && w < preferred[limit - 1].w) continue;
            let lo = 0;
            let hi = preferred.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                const other = preferred[mid];
                if (other.w > w || (other.w === w && other.id.localeCompare(n.id) <= 0)) lo = mid + 1;
                else hi = mid;
            }
            if (lo < limit) {
                preferred.splice(lo, 0, { id: n.id, w });
                if (preferred.length > limit) preferred.pop();
            }
        }
        return preferred;
    }, [showLabels, filtered.nodes, degreeMap]);

    const labelSet = useMemo(() => {
        if (!showLabels) return new Set<string>();
        const preferred = rankedLabels;
        const fullLimit = scene?.source === 'overview' ? 40 : DEFAULT_LOD_CONFIG.maxLabels;
        const semanticLimit = currentLODTier <= LODTier.LOW ? 0
            : currentLODTier === LODTier.MEDIUM ? 20 : fullLimit;
        const TOP = Math.min(semanticLimit, preferred.length);
        const set = new Set<string>();
        if (selectedId && filtered.nodes.some(node => node.id === selectedId)) set.add(selectedId);
        for (let i = 0; i < TOP; i++) set.add(String(preferred[i].id));
        return set;
    }, [showLabels, filtered.nodes, rankedLabels, selectedId, scene?.source, currentLODTier]);

    // Keep refs in sync with labelSet and showLabels
    useEffect(() => {
        showLabelsRef.current = showLabels || false;
        labelSetRef.current = labelSet;
    }, [showLabels, labelSet]);

    // Update node renderer when filtered data changes
    useEffect(() => {
        if (!nodeRendererRef.current) return;

        // If there are no filtered nodes, clear the renderer so the scene matches the current state
        if (!filtered.nodes.length) {
            nodeRendererRef.current.setNodeData([]);
            motionRaster.current?.setData([], nodeRelSize);
            return;
        }

        const palette = new Map(communityResult?.communities.map(c => [c.id, c.color]));
        const nodeData: NodeData[] = filtered.nodes.map(node => {
            // Get color from community or type
            let color: string | undefined;
            if (node.primary_color) {
                color = node.primary_color;
            } else if (communityResult) {
                const commId = communityResult.nodeCommunities.get(node.id);
                if (commId !== undefined) color = palette.get(commId);
            }
            if (!color && node.type === 'community') {
                color = `hsl(${publishedCommunityNumericID(node.id) % 360},72%,62%)`;
            }

            // Calculate size based on node value
            let size: number;
            const val = typeof node.val === 'number' ? node.val : 1;
            switch (node.type) {
                case 'community':
                    size = Math.max(2.5, Math.pow(val, 0.25)) * landmarkBodyScale(overviewRadiusRef.current);
                    break;
                case 'subreddit':
                    size = Math.max(2, Math.pow(val, 0.35));
                    break;
                case 'user':
                    size = Math.max(1.5, Math.pow(val, 0.5));
                    break;
                case 'post':
                    size = 1.4;
                    break;
                case 'comment':
                    size = 1;
                    break;
                default:
                    size = Math.max(1, Math.pow(val, 0.5));
            }

            return {
                id: node.id,
                type: node.type || 'default',
                x: node.x,
                y: node.y,
                z: node.z,
                size,
                color,
            };
        });

        nodeRendererRef.current.setNodeRelSize(nodeRelSize);
        nodeRendererRef.current.setNodeData(nodeData);
        motionRaster.current?.setData(scene?.revision ? nodeData : [], nodeRelSize);
        invalidate.current();
    }, [filtered, communityResult, nodeRelSize, scene?.revision]);

    // Update labels when label set or filtered data changes
    useEffect(() => {
        invalidate.current();
        if (!labelRendererRef.current || !showLabels || labelSet.size === 0) {
            // Clear labels if not showing
            if (labelRendererRef.current) {
                labelRendererRef.current.setLabels([]);
            }
            return;
        }

        const labelData: LabelData[] = filtered.nodes
            .filter(n => labelSet.has(n.id))
            .map(n => {
                const deg = degreeMap.get(n.id) || 1;
                const base = Math.max(2, Math.pow(deg, 0.35));
                const value = typeof n.val === 'number' ? n.val : 1;
                const visualRadius = (n.type === 'community'
                    ? Math.max(2.5, Math.pow(value, 0.25)) * landmarkBodyScale(overviewRadiusRef.current)
                    : base) * nodeRelSize;
                const size = (6 + Math.min(10, base)) / 8; // Normalize to fontSize multiplier
                
                return {
                    id: n.id,
                    text: `${n.type === 'community' && n.id !== selectedId ? (n.display_name || n.name || n.id).split(' · ')[0] : n.display_name || n.name || n.id}${n.bridge ? ' · BRIDGE' : ''}`,
                    position: {
                        x: n.x || 0,
                        y: (n.y || 0) + visualRadius + 7,
                        z: n.z || 0,
                    },
                    size,
                    priority: n.id === selectedId
                        ? 1000000
                        : n.type === 'community' ? 100000 + value
                        : n.type === 'subreddit' ? 10000 + value
                        : n.type === 'user' ? 1000 + value
                        : value,
                    alwaysVisible: n.id === selectedId,
                };
            })
            .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id));

        labelRendererRef.current.setLabels(labelData);
    }, [filtered.nodes, labelSet, degreeMap, showLabels, nodeRelSize, selectedId]);

    // Initialize/update force simulation
    useEffect(() => {
        if (!nodeRendererRef.current) return;

        // Revision worlds carry persisted coordinates. They must never be
        // re-simulated client-side: that would destroy scene continuity.
        if (scene?.revision) {
            simulationRef.current?.stop();
            return;
        }
        // Create simulation only for legacy/unpinned fallback data.
        if (!simulationRef.current) {
            simulationRef.current = new ForceSimulation({
                onTick: positions => {
                    invalidate.current();
                    if (nodeRendererRef.current) {
                        nodeRendererRef.current.updatePositions(positions);
                    }
                    if (linkRendererRef.current) {
                        linkRendererRef.current.updatePositions(positions);
                        linkRendererRef.current.refresh();
                    }
                    if (labelRendererRef.current && showLabels) {
                        labelRendererRef.current.updatePositions(positions);
                    }
                },
                physics,
                usePrecomputedPositions: usePrecomputedLayout,
            });
        }

        // Set data and start simulation
        simulationRef.current.setData(filtered.nodes, filtered.links);
        simulationRef.current.start();

        return () => {
            if (simulationRef.current) {
                simulationRef.current.stop();
            }
        };
    }, [filtered, physics, usePrecomputedLayout, showLabels, scene?.revision]);

    // Update physics when it changes
    useEffect(() => {
        if (simulationRef.current && physics) {
            simulationRef.current.updatePhysics(physics);
        }
    }, [physics]);

    // Set up links with LinkRenderer
    useEffect(() => {
        if (!linkRendererRef.current) return;

        // Set links data
        linkRendererRef.current.setLinks(filtered.links);

        if (!filtered.links.length) {
            linkRendererRef.current.refresh();
            invalidate.current();
            return;
        }
        // Build initial positions map from filtered nodes
        const positions = new Map<
            string,
            { x: number; y: number; z: number }
        >();
        for (const node of filtered.nodes) {
            if (
                node.x !== undefined &&
                node.y !== undefined &&
                node.z !== undefined
            ) {
                positions.set(node.id, { x: node.x, y: node.y, z: node.z });
            }
        }

        linkRendererRef.current.updatePositions(positions);
        linkRendererRef.current.refresh();
        invalidate.current();
    }, [filtered]);

    // Update link opacity. The frame loop applies it together with the LOD
    // multiplier, so the slider is not overridden a moment later.
    useEffect(() => {
        linkOpacityRef.current = linkOpacity;
        invalidate.current();
    }, [linkOpacity]);

    // Update size attenuation
    useEffect(() => {
        if (!nodeRendererRef.current) return;
        attenuation.current = sizeAttenuation;
        nodeRendererRef.current.setSizeAttenuation(sizeAttenuation);
        invalidate.current();
    }, [sizeAttenuation]);

    // A transient overlay touches only the hovered node's incident routes.
    useEffect(() => {
        const world = sceneRef.current;
        const renderer = nodeRendererRef.current;
        if (!world || !renderer) return;
        const id = previewId ?? selectedId;
        const center = id ? renderer.getNodePosition(id) : null;
        renderer.highlight(center);
        invalidate.current();
        if (!center || !filtered.links.length) return;
        const coordinates: number[] = [];
        for (const { source, target } of filtered.links) {
            const other = source === id ? target : target === id ? source : null;
            if (!other) continue;
            const end = renderer.getNodePosition(other);
            if (end) coordinates.push(center.x, center.y, center.z, end.x, end.y, end.z);
        }
        if (!coordinates.length) return;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(coordinates, 3));
        const material = new THREE.LineBasicMaterial({ color: 0xc8ff8d, transparent: true, opacity: .85, depthWrite: false });
        const routes = new THREE.LineSegments(geometry, material);
        world.add(routes);
        return () => {
            world.remove(routes);
            geometry.dispose();
            material.dispose();
        };
    }, [previewId, selectedId, filtered]);

    // Handle mouse interactions
    useEffect(() => {
        if (
            !containerRef.current ||
            !nodeRendererRef.current ||
            !cameraRef.current
        )
            return;

        const container = containerRef.current;
        const raycaster = raycasterRef.current;
        const mouse = mouseRef.current;
        const nodeRenderer = nodeRendererRef.current;
        const camera = cameraRef.current;

        const pickNode = (event: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            raycaster.setFromCamera(mouse, camera);
            return nodeRenderer.raycast(raycaster);
        };

        const clearHover = () => {
            cancelAnimationFrame(pending);
            if (tooltip.current) tooltip.current.hidden = true;
            setPreviewId(null);
            container.style.cursor = '';
        };
        let down: PointerEvent | undefined;
        let pending = 0;
        const handlePointerDown = (event: PointerEvent) => {
            clearHover();
            down = event;
        };
        const handlePointerMove = (event: PointerEvent) => {
            if (event.buttons) return;
            cancelAnimationFrame(pending);
            pending = requestAnimationFrame(() => hover(event));
        };
        const hover = (event: PointerEvent) => {
            const nodeId = pickNode(event);

            const tip = tooltip.current;
            const node = nodeId && resident.get(nodeId);
            if (!node || !tip) return clearHover();
            setPreviewId(node.id);
            container.style.cursor = 'pointer';
            tip.textContent = node.display_name || node.name || node.id;
            tip.hidden = false;
            tip.style.left = Math.min(event.clientX + 14, window.innerWidth - tip.offsetWidth - 12) + 'px';
            tip.style.top = Math.max(8, event.clientY - tip.offsetHeight - 14) + 'px';
        };

        const handlePointerUp = (event: PointerEvent) => {
            if (!down || down.pointerId !== event.pointerId || event.button !== 0 ||
                Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 5) return;
            down = undefined;
            const nodeId = pickNode(event);
            if (nodeId && onNodeSelect) {
                clearHover();
                const node = resident.get(nodeId) ?? filtered.nodes.find(candidate => candidate.id === nodeId);
                onNodeSelect(nodeId, node?.display_name || node?.name);
            }
        };

        container.addEventListener('pointerleave', clearHover);
        container.addEventListener('wheel', clearHover, { passive: true });
        container.addEventListener('pointerdown', handlePointerDown);
        container.addEventListener('pointermove', handlePointerMove);
        container.addEventListener('pointerup', handlePointerUp);

        return () => {
            cancelAnimationFrame(pending);
            container.removeEventListener('pointerleave', clearHover);
            container.removeEventListener('wheel', clearHover);
            container.removeEventListener('pointerdown', handlePointerDown);
            container.removeEventListener('pointermove', handlePointerMove);
            container.removeEventListener('pointerup', handlePointerUp);
        };
    }, [filtered, resident, onNodeSelect]);

    const handleSceneKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!filtered.nodes.length) return;
        const select = (index: number) => {
            const node = filtered.nodes[index];
            onNodeSelect?.(node.id, node.display_name || node.name);
            return node.id;
        };
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key === 'Home') { event.preventDefault(); home(); return; }
        if (event.key === '+' || event.key === '=') { zoom(.72); return; }
        if (event.key === '-') { zoom(1 / .72); return; }
        if (event.key === '[' || event.key === 'ArrowLeft') {
            event.preventDefault();
            keyboardNodeIndexRef.current = (keyboardNodeIndexRef.current - 1 + filtered.nodes.length) % filtered.nodes.length;
            select(keyboardNodeIndexRef.current);
        } else if (event.key === ']' || event.key === 'ArrowRight') {
            event.preventDefault();
            keyboardNodeIndexRef.current = (keyboardNodeIndexRef.current + 1) % filtered.nodes.length;
            select(keyboardNodeIndexRef.current);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            // The list may have shrunk since the index was last moved.
            keyboardNodeIndexRef.current = Math.min(keyboardNodeIndexRef.current, filtered.nodes.length - 1);
            onInspectNode?.(select(keyboardNodeIndexRef.current));
        }
    };

    // Focus camera on node
    useEffect(() => {
        if (
            !focusNodeId ||
            !cameraRef.current ||
            !controlsRef.current ||
            !nodeRendererRef.current
        )
            return;

        // Try to find node by id or name (case-insensitive)
        const matchedNode = resident.get(focusNodeId) ?? filtered.nodes.find(
            n =>
                n.id === focusNodeId ||
                n.name?.toLowerCase() === focusNodeId.toLowerCase(),
        );

        if (!matchedNode) return;

        const position = nodeRendererRef.current.getNodePosition(
            matchedNode.id,
        );
        if (position) {
            const val = typeof matchedNode.val === 'number' ? Math.max(1, matchedNode.val) : 1;
            const baseRadius = matchedNode.type === 'community' ? Math.max(2.5, Math.pow(val, .25)) * landmarkBodyScale(overviewRadiusRef.current)
                : matchedNode.type === 'subreddit' ? Math.max(2, Math.pow(val, .35))
                : matchedNode.type === 'user' ? Math.max(1.5, Math.pow(val, .5))
                : matchedNode.type === 'post' ? 1.4 : 1;
            const pose = poseForTarget(position, { radius: baseRadius * nodeRelSize, verticalFovDegrees: cameraRef.current.fov, margin: TRAVEL_FRAMING_MARGIN });
            flyTo(new THREE.Vector3(pose.x, pose.y, pose.z),
                new THREE.Vector3(pose.targetX, pose.targetY, pose.targetZ));
        }
    }, [focusNodeId, filtered, nodeRelSize, flyTo, resident]);

    // Update scene background color when theme changes
    useEffect(() => {
        if (!sceneRef.current) return;
        sceneRef.current.background = theme === 'dark' ? null : new THREE.Color(0xf8f9fa);
        invalidate.current();
    }, [theme]);

    // Show WebGL warning if not supported
    if (!webglSupported) {
        throw new Error('WebGL is not supported in your browser');
    }

    return (
        <div className='atlas-universe relative h-dvh w-full'>
            {/* The skeleton overlays the canvas during the initial load instead of
                replacing it, so the renderer and camera built on mount survive. */}
            {loading && !initialLoadComplete && (
                <div className='absolute inset-0 z-30'>
                    <LoadingSkeleton />
                </div>
            )}
            {error && (
                <div className='absolute top-36 left-3 z-40 bg-red-900/70 text-red-100 rounded-sm px-3 py-2 text-sm max-w-md'>
                    <div className='flex items-start gap-2'>
                        <svg
                            className='w-5 h-5 shrink-0 mt-0.5'
                            fill='none'
                            viewBox='0 0 24 24'
                            stroke='currentColor'
                        >
                            <path
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                strokeWidth={2}
                                d='M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'
                            />
                        </svg>
                        <div className='flex-1'>
                            <p className='font-medium mb-1'>
                                Error loading graph
                            </p>
                            <p className='text-xs opacity-90'>{error}</p>
                            <button
                                onClick={() => load()}
                                className='mt-2 px-3 py-1 bg-red-700 hover:bg-red-600 rounded-sm text-sm font-medium transition-colors'
                            >
                                Retry
                            </button>
                        </div>
                    </div>
                </div>
            )}
            <div ref={tooltip} className="atlas-tooltip" hidden />
            {scene?.regionQuery && scene.continuation && scene.nodes.length < MAX_RENDER_NODES && !selectedId && (
                <button className="atlas-open" disabled={loading} onClick={loadMore}>
                    <Icon name="plus" /> {loading ? 'Loading…' : 'Load more here'}
                </button>
            )}
            {!props.advanced && !selectedId && scene?.source === 'overview' && filtered.nodes.length <= 2000 && (
                <CommunityDirectory key={isMobile || isTablet ? "compact" : "wide"} nodes={filtered.nodes} degrees={degreeMap} preview={setPreviewId}
                    highlighted={previewId ?? undefined} compact={isMobile || isTablet}
                    select={node => onNodeSelect?.(node.id, node.display_name || node.name)} />
            )}
            <div className="atlas-tools" role="group" aria-label="Camera controls">
                <button aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoom(.72)}><Icon name="plus" /></button>
                <button aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoom(1 / .72)}><Icon name="minus" /></button>
                <button aria-label="World view" title="World view (R)" onClick={home}><Icon name="fit" /></button>
                <button aria-label="Show labels" title="Show labels (L)" aria-pressed={showLabels} onClick={props.onToggleLabels}><Icon name="text" /></button>
            </div>
            <div className="atlas-status">
                <span className="signal-dot" />
                <span role="status">{loading ? 'Loading…' : `${filtered.nodes.length.toLocaleString()} ${scene?.source === 'overview' && filtered.nodes[0]?.type === 'community' ? 'communities' : 'nodes'}`}</span>
                {props.advanced ? <label><input type="checkbox" checked={onlyLinked} onChange={() => setOnlyLinked(v => !v)} /> Linked only</label>
                    : <small>Drag to orbit · Scroll to zoom</small>}
            </div>
            <div
                ref={containerRef}
                className='h-full w-full touch-none'
                role='application'
                tabIndex={0}
                data-visible-node-count={filtered.nodes.length}
                data-visible-label-count={labelSet.size}
                data-revision={scene?.revision || 'legacy'}
                aria-label='Interactive community universe. Drag to orbit, scroll to travel, use left and right arrows to move through visible objects, and Enter to inspect.'
                onKeyDown={handleSceneKeyDown}
            />
            <PerformanceHUD
                renderer={rendererRef.current}
                nodeCount={filtered.nodes.length}
                totalNodeCount={graphData?.nodes.length || 0}
                simulationState={scene?.revision ? 'precomputed' : 'active'}
                lodLevel={currentLODTier}
            />
            {!isMobile && !selectedId && <Minimap
                size={144}
                cameraPosition={currentCamera}
                cameraTarget={currentCameraTarget}
                communityResult={communityResult as import('../utils/communityDetection').CommunityResult | null}
                nodes={filtered.nodes}
                onCameraMove={(position) => {
                    flyTo(new THREE.Vector3(position.x, position.y, position.z),
                        new THREE.Vector3(position.x, position.y, 0));
                }}
            />}
        </div>
    );
}
