import Admin from "./components/Admin";
import Sidebar from "./components/Sidebar.tsx";
import Communities from "./components/Communities";
import Catalog from "./components/Catalog";
import Dashboard from "./components/Dashboard";
import Graph2D from "./components/Graph2D";
import Graph3D from "./components/Graph3D.tsx";
import Inspector from "./components/Inspector.tsx";
import Legend from "./components/Legend.tsx";
import ShareButton from "./components/ShareButton.tsx";
import SearchBar, { type SearchBarHandle } from "./components/SearchBar.tsx";
import ErrorBoundary from "./components/ErrorBoundary.tsx";
import GraphErrorFallback from "./components/GraphErrorFallback.tsx";
import KeyboardShortcutsHelp from "./components/KeyboardShortcutsHelp.tsx";
import FieldGuide from "./components/FieldGuide.tsx";
import type { TypeFilters } from "./types/ui";
import type { CommunityResult } from "./utils/communityDetection";
import { readStateFromURL, writeStateToURL, type AppState } from "./utils/urlState";
import { useEffect, useState, useCallback, useRef } from "react";
import { detectWebGLSupport } from "./utils/webglDetect";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";

function readableSelection(id: string): string {
  const withoutPrefix = id.replace(/^(subreddit|user|post|comment)[_:]/i, "").replace(/^c:/i, "");
  const label = withoutPrefix.replace(/[_:.-]+/g, " ").trim();
  return label ? label.replace(/\b\w/g, character => character.toUpperCase()) : id;
}

function App() {
  // Initialize state from URL if available
  const urlState = readStateFromURL();
  const catalogEnabled = String(import.meta.env.VITE_CATALOG_ENABLED ?? "false").toLowerCase() === "true";

  const [filters, setFilters] = useState<TypeFilters>(() => {
    if (urlState.filters) return urlState.filters;
    return {
      subreddit: true,
      user: true,
      post: true,
      comment: false,
    };
  });
  
  const [minDegree, setMinDegree] = useState<number | undefined>(urlState.minDegree);
  const [maxDegree, setMaxDegree] = useState<number | undefined>(urlState.maxDegree);
  
  const [linkOpacity, setLinkOpacity] = useState(0.14);
  const [nodeRelSize, setNodeRelSize] = useState(5);
  const [physics, setPhysics] = useState<{
    chargeStrength: number;
    linkDistance: number;
    velocityDecay: number;
    cooldownTicks: number;
    collisionRadius: number;
    autoTune?: boolean;
  }>({
    chargeStrength: -220,
    linkDistance: 120,
    velocityDecay: 0.88,
    cooldownTicks: 80,
    collisionRadius: 3,
    autoTune: true, // Enable auto-tune by default for stability
  });
  const [focusNodeId, setFocusNodeId] = useState<string | undefined>();
  const [showLabels, setShowLabels] = useState(true);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  // The display name of the selection when the view that selected it knows
  // one; ids such as c:new:<hash> have no readable form.
  const [selectedName, setSelectedName] = useState<string | undefined>();
  const [subredditSize, setSubredditSize] = useState<
    "subscribers" | "activeUsers" | "contentActivity" | "interSubLinks"
  >("subscribers");
  const [viewMode, setViewMode] = useState<
    "3d" | "2d" | "dashboard" | "communities" | "catalog" | "admin"
  >(() => {
    // Prefer URL state over localStorage
    if (urlState.viewMode && (urlState.viewMode !== "catalog" || catalogEnabled)) return urlState.viewMode;
    const saved =
      typeof localStorage !== "undefined"
        ? localStorage.getItem("viewMode")
        : null;
    if (
      saved === "2d" ||
      saved === "3d" ||
      saved === "dashboard" ||
      saved === "communities" ||
      saved === "catalog" ||
      saved === "admin"
    ) {
      return saved;
    }
    return "3d";
  });
  const [experienceMode, setExperienceMode] = useState<"explore" | "analyst">(() => {
    try {
      return localStorage.getItem("experienceMode") === "analyst" ? "analyst" : "explore";
    } catch {
      return "explore";
    }
  });
  const [communityResult, setCommunityResult] =
    useState<CommunityResult | null>(null);
  const [useCommunityColors, setUseCommunityColors] = useState(() => {
    if (urlState.useCommunityColors !== undefined) return urlState.useCommunityColors;
    return false;
  });
  const [usePrecomputedLayout, setUsePrecomputedLayout] = useState<boolean>(
    () => {
      if (urlState.usePrecomputedLayout !== undefined) return urlState.usePrecomputedLayout;
      try {
        const saved = localStorage.getItem("usePrecomputedLayout");
        if (saved === "true" || saved === "false") return saved === "true";
      } catch {
        /* ignore */
      }
      return true; // default: on
    }
  );
  
  const [sizeAttenuation, setSizeAttenuation] = useState<boolean>(() => {
    if (urlState.sizeAttenuation !== undefined) return urlState.sizeAttenuation;
    return true; // default: enabled for better depth perception
  });
  
  const [enableAdaptiveLOD, setEnableAdaptiveLOD] = useState<boolean>(() => {
    if (urlState.enableAdaptiveLOD !== undefined) return urlState.enableAdaptiveLOD;
    try {
      const saved = localStorage.getItem("enableAdaptiveLOD");
      if (saved === "true" || saved === "false") return saved === "true";
    } catch {
      /* ignore */
    }
    return true; // default: enabled for better performance
  });
  
  const [currentLODTier, setCurrentLODTier] = useState<number>(3); // Start at HIGH tier
  
  const [camera3dRef, setCamera3dRef] = useState<{ x: number; y: number; z: number } | undefined>(urlState.camera3d);
  const [camera2dRef, setCamera2dRef] = useState<{ x: number; y: number; zoom: number } | undefined>(urlState.camera2d);
  
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [showFieldGuide, setShowFieldGuide] = useState(false);
  const [showOrientation, setShowOrientation] = useState(() => {
    try { return localStorage.getItem("clustr-oriented") !== "true"; } catch { return true; }
  });
  
  // Ref for search bar to enable focus from keyboard shortcuts
  const searchInputRef = useRef<SearchBarHandle | null>(null);
  const closeFieldGuide = useCallback(() => setShowFieldGuide(false), []);
  // Stable identities: the graph views bind pointer listeners against these.
  const [inspecting, setInspecting] = useState(false);
  const selectNode = useCallback((id?: string, name?: string) => {
    if (!id) setInspecting(false);
    setFocusNodeId(id);
    setSelectedId(id);
    setSelectedName(id ? name : undefined);
  }, []);
  const inspectNode = useCallback((id: string) => {
    setFocusNodeId(id);
    setSelectedId(id);
    setInspecting(true);
  }, []);
  const clearSelection = useCallback(() => {
    setInspecting(false);
    setSelectedId(undefined);
    setFocusNodeId(undefined);
    setSelectedName(undefined);
  }, []);
  const selectionLabel = selectedId ? selectedName || readableSelection(selectedId) : undefined;

  // Persist view mode
  useEffect(() => {
    try {
      localStorage.setItem("viewMode", viewMode);
    } catch {
      /* ignore */
    }
  }, [viewMode]);

  useEffect(() => {
    try {
      localStorage.setItem("experienceMode", experienceMode);
    } catch {
      /* ignore */
    }
  }, [experienceMode]);

  useEffect(() => {
    try {
      localStorage.setItem(
        "usePrecomputedLayout",
        usePrecomputedLayout ? "true" : "false"
      );
    } catch {
      /* ignore */
    }
  }, [usePrecomputedLayout]);
  
  useEffect(() => {
    try {
      localStorage.setItem(
        "enableAdaptiveLOD",
        enableAdaptiveLOD ? "true" : "false"
      );
    } catch {
      /* ignore */
    }
  }, [enableAdaptiveLOD]);

  // Sync state to URL with debouncing to avoid excessive history API calls
  const urlWriteTimeoutRef = useRef<number | null>(null);
  
  useEffect(() => {
    // Clear any pending timeout
    if (urlWriteTimeoutRef.current !== null) {
      clearTimeout(urlWriteTimeoutRef.current);
    }
    
    // Debounce URL writes by 500ms
    urlWriteTimeoutRef.current = window.setTimeout(() => {
      writeStateToURL({
        viewMode,
        filters,
        minDegree,
        maxDegree,
        camera3d: camera3dRef,
        camera2d: camera2dRef,
        useCommunityColors,
        usePrecomputedLayout,
        sizeAttenuation,
        enableAdaptiveLOD,
      });
    }, 500);

    return () => {
      if (urlWriteTimeoutRef.current !== null) {
        clearTimeout(urlWriteTimeoutRef.current);
      }
    };
  }, [viewMode, filters, minDegree, maxDegree, camera3dRef, camera2dRef, useCommunityColors, usePrecomputedLayout, sizeAttenuation, enableAdaptiveLOD]);

  // Callback to get current state for sharing
  const getShareState = useCallback((): AppState => ({
    viewMode,
    filters,
    minDegree,
    maxDegree,
    camera3d: camera3dRef,
    camera2d: camera2dRef,
    useCommunityColors,
    usePrecomputedLayout,
    sizeAttenuation,
    enableAdaptiveLOD,
  }), [viewMode, filters, minDegree, maxDegree, camera3dRef, camera2dRef, useCommunityColors, usePrecomputedLayout, sizeAttenuation, enableAdaptiveLOD]);

  // Keyboard shortcut handlers
  const handleFocusSearch = useCallback(() => {
    if (viewMode !== "admin") {
      searchInputRef.current?.focus();
    }
  }, [viewMode]);

  // Keyboard shortcuts
  useKeyboardShortcuts({
    onFocusSearch: viewMode === "admin" ? undefined : handleFocusSearch,
    
    // Sidebar toggle is handled in Sidebar component itself via Ctrl+B
    
    onSwitch3D: useCallback(() => {
      if (viewMode !== "3d" && viewMode !== "admin") {
        setViewMode("3d");
      }
    }, [viewMode]),
    
    onSwitch2D: useCallback(() => {
      if (viewMode !== "2d" && viewMode !== "admin") {
        setViewMode("2d");
      }
    }, [viewMode]),
    
    onSwitchCommunity: useCallback(() => {
      if (viewMode !== "communities" && viewMode !== "admin") {
        setViewMode("communities");
      }
    }, [viewMode]),
    
    onToggleLabels: useCallback(() => {
      if (viewMode === "3d" || viewMode === "2d") {
        setShowLabels(prev => !prev);
      }
    }, [viewMode]),
    
    onEscape: useCallback(() => {
      // Close help overlay if open
      if (showShortcutsHelp) {
        setShowShortcutsHelp(false);
        return;
      }
      // Otherwise deselect node
      clearSelection();
    }, [showShortcutsHelp, clearSelection]),
    
    onShowHelp: useCallback(() => {
      setShowShortcutsHelp(prev => !prev);
    }, []),
    
    // Note: Fit graph, reset camera, and arrow navigation require graph instance methods
    // These will be handled by exposing methods from Graph3D/Graph2D components
    // For now, we'll leave them undefined and implement in a follow-up if needed
  });

  return (
    <div className="observatory-shell h-screen w-full">
      <a href="#main-content" className="skip-link">Skip to universe</a>
      {/* Accessibility: Screen reader announcements for state changes */}
      <div 
        role="status" 
        aria-live="polite" 
        aria-atomic="true"
        className="sr-only"
        id="screen-reader-announcements"
      >
        {selectionLabel ? `Selected ${selectionLabel}.` : `Showing ${viewMode === "3d" ? "the three dimensional universe" : viewMode}.`}
      </div>

      <header className="instrument-panel fixed inset-x-0 top-0 z-50 flex h-16 items-center justify-between gap-3 border-x-0 border-t-0 px-4 md:h-20 md:px-6">
        <div className="flex items-center gap-3 font-semibold tracking-tight text-white">
          <img src="/brand/clustr/mark.svg" width="36" height="36" alt="" />
          CLUSTR
        </div>
        {viewMode !== "admin" && viewMode !== "catalog" && (
          <div className="absolute inset-x-3 top-[4.5rem] md:static md:mx-4 md:w-full md:max-w-xl">
            <SearchBar ref={searchInputRef} onSelectNode={(id, name) => {
              selectNode(id, name);
              if (viewMode !== "3d" && viewMode !== "2d") setViewMode("3d");
            }} />
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <button aria-label="Field guide" onClick={() => setShowFieldGuide(true)} className="instrument-button rounded-lg px-3 text-xs"><span className="hidden sm:inline">Field guide</span>?</button>
          <button type="button" aria-label={experienceMode === "explore" ? "Analyst" : "Explore"} aria-pressed={experienceMode === "analyst"} data-active={experienceMode === "analyst"} onClick={() => setExperienceMode(mode => mode === "explore" ? "analyst" : "explore")} className="instrument-button rounded-lg border-white/15 px-3 text-xs">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 5h14M1 11h14"/><path d="M5 2v6m6 0v6" strokeWidth="3"/></svg>
            {experienceMode === "explore" ? "Analyst" : "Explore"}
          </button>
        </div>
      </header>

      <nav aria-label="Primary views" className="instrument-panel fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-50 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full p-1.5">
        {([
          ["3d", "Universe"],
          ["2d", "Map"],
          ["dashboard", "Data"],
          ["communities", "Places"],
          ["catalog", "Catalog"],
        ] as const).filter(([mode]) => mode !== "catalog" || catalogEnabled).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => setViewMode(mode)}
            data-active={viewMode === mode}
            aria-current={viewMode === mode ? "page" : undefined}
            className="instrument-button rounded-full px-3 text-[11px] sm:px-4 sm:text-xs"
          >
            {label}
          </button>
        ))}
      </nav>
      
      {/* Main content area */}
      <main id="main-content" tabIndex={-1} className="relative z-0 h-full w-full">
        {viewMode === "admin" ? (
          <section className="content-view"><Admin
            onViewMode={(mode: "3d" | "2d") => {
              setViewMode(mode);
            }}
          /></section>
        ) : viewMode === "dashboard" ? (
          <section className="content-view"><Dashboard
            onViewMode={(mode: "3d" | "2d") => {
              setViewMode(mode);
            }}
            onFocusNode={selectNode}
          /></section>
        ) : viewMode === "catalog" ? (
          <section className="content-view catalog-content-view"><Catalog onLocate={(id) => { selectNode(id); setViewMode("3d"); }} /></section>
        ) : viewMode === "communities" ? (
        <section className="content-view"><Communities
          onViewMode={(mode: "3d" | "2d") => {
            setViewMode(mode);
          }}
          onFocusNode={(id) => {
            setFocusNodeId(id);
            setSelectedId(id);
          }}
          onApplyCommunityColors={(result) => {
            setCommunityResult(result);
            setUseCommunityColors(true);
          }}
        /></section>
      ) : (
        <>
          {experienceMode === "analyst" && <Sidebar
            filters={filters}
            onFiltersChange={setFilters}
            minDegree={minDegree}
            onMinDegreeChange={setMinDegree}
            maxDegree={maxDegree}
            onMaxDegreeChange={setMaxDegree}
            linkOpacity={linkOpacity}
            onLinkOpacityChange={setLinkOpacity}
            nodeRelSize={nodeRelSize}
            onNodeRelSizeChange={setNodeRelSize}
            physics={physics}
            onPhysicsChange={setPhysics}
            subredditSize={subredditSize}
            onSubredditSizeChange={setSubredditSize}
            onFocusNode={setFocusNodeId}
            showLabels={showLabels}
            onShowLabelsChange={setShowLabels}
            graphMode={viewMode === "3d" ? "3d" : "2d"}
            onGraphModeChange={(mode) => setViewMode(mode)}
            onShowDashboard={() => setViewMode("dashboard")}
            onShowCommunities={() => setViewMode("communities")}
            onShowAdmin={() => setViewMode("admin")}
            useCommunityColors={useCommunityColors}
            onToggleCommunityColors={(enabled) =>
              setUseCommunityColors(enabled)
            }
            usePrecomputedLayout={usePrecomputedLayout}
            onTogglePrecomputedLayout={(enabled) =>
              setUsePrecomputedLayout(enabled)
            }
            sizeAttenuation={sizeAttenuation}
            onToggleSizeAttenuation={(enabled) =>
              setSizeAttenuation(enabled)
            }
            enableAdaptiveLOD={enableAdaptiveLOD}
            onToggleAdaptiveLOD={(enabled) =>
              setEnableAdaptiveLOD(enabled)
            }
            currentLODTier={currentLODTier}
          />}
          {experienceMode === "analyst" && <ShareButton getState={getShareState} />}
          {viewMode === "3d" ? (
            <ErrorBoundary
              fallback={(error, retry) => (
                <GraphErrorFallback
                  error={error}
                  onRetry={retry}
                  onFallbackTo2D={() => setViewMode("2d")}
                  mode="3d"
                  webglSupported={detectWebGLSupport()}
                />
              )}
            >
              <Graph3D
                advanced={experienceMode === "analyst"}
                filters={filters}
                minDegree={minDegree}
                maxDegree={maxDegree}
                linkOpacity={linkOpacity}
                nodeRelSize={nodeRelSize}
                physics={physics}
                subredditSize={subredditSize}
                focusNodeId={focusNodeId}
                showLabels={showLabels}
                selectedId={selectedId}
                onNodeSelect={selectNode}
                onInspectNode={inspectNode}
                communityResult={useCommunityColors ? communityResult : null}
                usePrecomputedLayout={usePrecomputedLayout}
                initialCamera={camera3dRef}
                onCameraChange={setCamera3dRef}
                sizeAttenuation={sizeAttenuation}
                enableAdaptiveLOD={enableAdaptiveLOD}
                onLODTierChange={setCurrentLODTier}
              />
            </ErrorBoundary>
          ) : (
            <ErrorBoundary
              fallback={(error, retry) => (
                <GraphErrorFallback
                  error={error}
                  onRetry={retry}
                  mode="2d"
                />
              )}
            >
              <Graph2D
                filters={filters}
                minDegree={minDegree}
                maxDegree={maxDegree}
                linkOpacity={linkOpacity}
                nodeRelSize={nodeRelSize}
                physics={physics}
                subredditSize={subredditSize}
                focusNodeId={focusNodeId}
                showLabels={showLabels}
                selectedId={selectedId}
                onNodeSelect={selectNode}
                onInspectNode={inspectNode}
                communityResult={useCommunityColors ? communityResult : null}
                usePrecomputedLayout={usePrecomputedLayout}
                initialCamera={camera2dRef}
                onCameraChange={setCamera2dRef}
              />
            </ErrorBoundary>
          )}
          {experienceMode === "analyst" && <Legend
            filters={filters}
            useCommunityColors={useCommunityColors}
            communityCount={communityResult?.communities.length}
          />}
          {selectedId && (inspecting || experienceMode === "analyst") && <Inspector
            selected={selectedId && selectionLabel ? { id: selectedId, name: selectionLabel } : undefined}
            onClear={clearSelection}
            onFocus={selectNode}
          />}
        </>
        )}
      </main>

      {showOrientation && !selectedId && viewMode === "3d" && experienceMode === "explore" && (
        <aside className="instrument-panel fixed bottom-24 left-3 z-40 max-w-[min(19rem,calc(100vw-1.5rem))] rounded-2xl p-4 xl:bottom-6 xl:left-5" aria-label="Universe orientation">
          <h2 className="text-sm font-semibold text-white">Explore the community graph</h2>
          <p className="mt-2 text-sm leading-5 text-[#a5b8b4]">Drag to orbit. Zoom in to reveal subreddits, users and posts. Select an object to see its connections.</p>
          <div className="mt-4 flex gap-2"><button className="instrument-button rounded-full border-white/15 px-4 text-xs text-white" onClick={() => { setShowOrientation(false); try { localStorage.setItem("clustr-oriented", "true"); } catch { /* ignore */ } }}>Begin exploring</button><button className="instrument-button rounded-full px-3 text-xs" onClick={() => setShowFieldGuide(true)}>How it works</button></div>
        </aside>
      )}

      {selectedId && !inspecting && experienceMode === "explore" && (viewMode === "3d" || viewMode === "2d") && (
        <aside className="instrument-panel fixed bottom-24 left-1/2 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-4 rounded-full py-2 pl-4 pr-2" aria-label="Selected object">
          <span className="signal-dot" aria-hidden="true" />
          <div className="min-w-0"><p className="instrument-label">Selected entity</p><p className="max-w-48 truncate text-sm font-medium text-white">{selectionLabel}</p></div>
          <button type="button" className="instrument-button rounded-full px-3 text-[11px] text-white" onClick={() => setInspecting(true)}>Inspect</button>
          <button type="button" className="instrument-button rounded-full px-3 text-[11px]" aria-label="Clear selection" onClick={clearSelection}>×</button>
        </aside>
      )}
      
      {/* Keyboard shortcuts help overlay */}
      <KeyboardShortcutsHelp 
        isOpen={showShortcutsHelp}
        onClose={() => setShowShortcutsHelp(false)}
      />
      <FieldGuide open={showFieldGuide} onClose={closeFieldGuide} />
    </div>
  );
}

export default App;
