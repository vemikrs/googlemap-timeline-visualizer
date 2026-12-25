import React, { useState, useEffect, useRef, useMemo } from 'react';
import type { Map as LeafletMap, Polyline, Marker, LatLngBounds } from 'leaflet';
import type { Point, MapTheme, PrivacyLevelId, RegionPresetId, TimelineStats } from './types';
import { obfuscatePoints, PRIVACY_LEVELS, REGION_PRESETS } from './types';
import { processData } from './utils/dataProcessor';
import {
  loadLeaflet,
  getTileLayerUrl,
  getTileReferenceLayerUrl,
  getTileLayerMaxNativeZoom,
  getTileLayerAttribution,
  preloadTilesForPoints,
  calculateDistance,
  getPanThreshold,
} from './utils/mapHelpers';
import { calculateStats } from './utils/statsCalculator';
import SettingsModal from './components/SettingsModal';
import YearFilterModal from './components/YearFilterModal';
import TimestampHeader from './components/TimestampHeader';
import ControllerHUD from './components/ControllerHUD';
import FFmpegDownloadModal from './components/FFmpegDownloadModal';
import RecordingOverlay from './components/RecordingOverlay';
import ExportModal from './components/ExportModal';
import HelpModal from './components/HelpModal';
import PrivacyLevelModal from './components/PrivacyLevelModal';
import RecordingPrivacyPrompt from './components/RecordingPrivacyPrompt';
import ZoomSettingsModal from './components/ZoomSettingsModal';
import RegionSettingsModal from './components/RegionSettingsModal';
import MiniMap from './components/MiniMap';
import DiagnosticsModal from './components/DiagnosticsModal';
import { ShareModal, StatsCard } from './components/share';
import { useVideoRecorder } from './hooks/useVideoRecorder';
import { useShareableState } from './hooks/useShareableState';

/**
 * Google Maps Timeline Visualizer (Location History JSON Optimized)
 * 修正版: 日本地図レベルの定点モードと、現在地へのフォーカスボタンを追加。
 */

// ズームレベル定数
const DEFAULT_ZOOM_WIDE = 5;      // 広域モード（日本全体）
const DEFAULT_ZOOM_FOCUS = 11;   // 拡大モード（既定）
const MAX_ZOOM_FOCUS = 15;       // フォーカスボタン押下時
const DEFAULT_MAX_SPEED_FOCUS = 10; // 拡大モード時の最大速度（既定）

// ファイルサイズ上限（500MB）
const MAX_FILE_SIZE_MB = 500;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

const App: React.FC = () => {
  // --- States ---
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [rawPoints, setRawPoints] = useState<Point[]>([]); 
  const [points, setPoints] = useState<Point[]>([]); 
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const [selectedYearStart, setSelectedYearStart] = useState<number | null>(null);
  const [selectedYearEnd, setSelectedYearEnd] = useState<number | null>(null);
  
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(5); 
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [samplingRate] = useState<number>(5); 
  const [mapTheme, setMapTheme] = useState<MapTheme>('light'); 
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isWideView, setIsWideView] = useState<boolean>(true);
  const [showCoordinates, setShowCoordinates] = useState<boolean>(false);
  const [showYearFilter, setShowYearFilter] = useState<boolean>(false);
  const [showInitialHints, setShowInitialHints] = useState<boolean>(false);
  const [showHelp, setShowHelp] = useState<boolean>(false);
  const [isDemoLoading, setIsDemoLoading] = useState<boolean>(false);
  const [focusZoomLevel, setFocusZoomLevel] = useState<number>(DEFAULT_ZOOM_FOCUS);
  const [maxSpeedFocusMode, setMaxSpeedFocusMode] = useState<number>(DEFAULT_MAX_SPEED_FOCUS);
  const [showZoomSettings, setShowZoomSettings] = useState<boolean>(false);
  const [regionPreset, setRegionPreset] = useState<RegionPresetId>('auto');
  const [dataBounds, setDataBounds] = useState<LatLngBounds | null>(null);
  const [showRegionSettings, setShowRegionSettings] = useState<boolean>(false);
  
  // Share Modal State
  const [showShareModal, setShowShareModal] = useState<boolean>(false);
  const [showStats, setShowStats] = useState<boolean>(false);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(false);
  
  // Privacy Level State
  const [privacyLevel, setPrivacyLevel] = useState<PrivacyLevelId>('none');
  const [showPrivacyModal, setShowPrivacyModal] = useState<boolean>(false);
  const [showRecordingPrivacyPrompt, setShowRecordingPrivacyPrompt] = useState<boolean>(false);

  // --- Refs ---
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstance = useRef<LeafletMap | null>(null);
  const polylineRef = useRef<Polyline | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const animationRef = useRef<number | null>(null);
  const panThrottleRef = useRef<number>(0);
  const prevPointRef = useRef<Point | null>(null);

  // --- Video Recorder ---
  const recorder = useVideoRecorder({
    targetRef: mapContainerRef,
    fps: 10,
    maxDuration: 30,
    resolution: 0.6,
    format: 'mp4',
  });

  // --- Shareable State (Deep Links) ---
  const { initialState, isInitialized } = useShareableState();

  // --- Stats Calculation (元データから計算、間引き前) ---
  const stats: TimelineStats = useMemo(() => {
    // 年度フィルターを適用した元データから統計を計算
    let filteredRaw = rawPoints;
    if (selectedYearStart !== null && selectedYearEnd !== null) {
      filteredRaw = rawPoints.filter(p => p.year >= selectedYearStart && p.year <= selectedYearEnd);
    }
    return calculateStats(filteredRaw);
  }, [rawPoints, selectedYearStart, selectedYearEnd]);

  // --- Year Range Helper ---
  const yearRange = useMemo(() => ({
    start: selectedYearStart ?? availableYears[availableYears.length - 1] ?? new Date().getFullYear(),
    end: selectedYearEnd ?? availableYears[0] ?? new Date().getFullYear(),
  }), [selectedYearStart, selectedYearEnd, availableYears]);

  // --- Apply URL params on init ---
  useEffect(() => {
    if (isInitialized && initialState) {
      if (initialState.theme) {
        setMapTheme(initialState.theme);
      }
      if (initialState.view) {
        setIsWideView(initialState.view === 'wide');
      }
      if (initialState.speed) {
        setPlaybackSpeed(initialState.speed);
      }
      // yearStart/yearEnd は rawPoints 読み込み後に適用
    }
  }, [isInitialized, initialState]);

  // --- Map Initialization ---
  useEffect(() => {
    if (!mapRef.current || mapInstance.current) return;

    loadLeaflet().then(() => {
      if (!window.L || !mapRef.current || mapInstance.current) return;
      const L = window.L;
      mapInstance.current = L.map(mapRef.current, { 
        zoomControl: false, 
        preferCanvas: true,
        attributionControl: false
      }).setView([36.2048, 138.2529], 5);
      
      // Add simple text-only attribution
      L.control.attribution({
        prefix: '<a href="https://leafletjs.com" target="_blank">Leaflet</a>'
      }).addTo(mapInstance.current);
      
      updateTileLayer();
    }).catch(err => {
      setErrorMsg('マップの初期化に失敗しました: ' + err.message);
    });

    return () => { 
      if (mapInstance.current) { 
        mapInstance.current.remove(); 
        mapInstance.current = null; 
      } 
    };
  }, []);

  const updateTileLayer = () => {
    if (!mapInstance.current || !window.L) return;
    const L = window.L;
    
    mapInstance.current.eachLayer((layer) => { 
      if (layer instanceof L.TileLayer) {
        mapInstance.current!.removeLayer(layer); 
      }
    });
    
    const url = getTileLayerUrl(mapTheme);
    const maxNativeZoom = getTileLayerMaxNativeZoom(mapTheme);
    L.tileLayer(url, { 
      attribution: getTileLayerAttribution(mapTheme),
      maxNativeZoom,
      crossOrigin: 'anonymous'  // CORS対応：録画機能で必要
    }).addTo(mapInstance.current);

    const referenceUrl = getTileReferenceLayerUrl(mapTheme);
    if (referenceUrl) {
      L.tileLayer(referenceUrl, {
        maxNativeZoom,
        crossOrigin: 'anonymous'
      }).addTo(mapInstance.current);
    }
  };

  useEffect(() => {
    updateTileLayer();
  }, [mapTheme]);

  // --- Calculate Data Bounds ---
  const calculateBounds = (pts: Point[]): LatLngBounds | null => {
    if (!window.L || pts.length === 0) return null;
    const L = window.L;
    const validPoints = pts.filter(p => typeof p.lat === 'number' && typeof p.lng === 'number');
    if (validPoints.length === 0) return null;
    
    const latlngs = validPoints.map(p => L.latLng(p.lat, p.lng));
    return L.latLngBounds(latlngs);
  };

  // --- Wide View Mode Logic ---
  useEffect(() => {
    if (!mapInstance.current || !points.length) return;
    if (isWideView) {
      // 地域プリセットに基づいて表示
      if (regionPreset === 'auto' && dataBounds) {
        // 自動: データ範囲にフィット
        mapInstance.current.fitBounds(dataBounds, { padding: [30, 30], animate: true });
      } else {
        // プリセット指定: プリセットの中心とズームを使用
        const preset = REGION_PRESETS.find(p => p.id === regionPreset) || REGION_PRESETS[1]; // fallback to Japan
        if (regionPreset === 'auto') {
          // autoでboundsがない場合は日本をフォールバック
          mapInstance.current.setView([36.2048, 138.2529], DEFAULT_ZOOM_WIDE, { animate: true });
        } else {
          mapInstance.current.setView(preset.center, preset.zoom, { animate: true });
        }
      }
    } else if (currentIndex < points.length) {
      const cp = points[currentIndex];
      if (cp) {
        mapInstance.current.setView([cp.lat, cp.lng], focusZoomLevel, { animate: true });
      }
    }
  }, [isWideView, points.length, currentIndex, focusZoomLevel, regionPreset, dataBounds]);

  // --- Helper Functions ---
  const focusOnCurrent = () => {
    if (!mapInstance.current || points.length === 0) return;
    const cp = points[currentIndex];
    if (!cp) return;
    setIsWideView(false);
    mapInstance.current.setView([cp.lat, cp.lng], MAX_ZOOM_FOCUS, { animate: true });
  };

  // 設定をリセット（データは保持）
  const resetSettings = () => {
    setMapTheme('light');
    setShowCoordinates(false);
    setFocusZoomLevel(DEFAULT_ZOOM_FOCUS);
    setMaxSpeedFocusMode(DEFAULT_MAX_SPEED_FOCUS);
    setPrivacyLevel('none');
    setRegionPreset('auto');
    setPlaybackSpeed(5);
    setIsWideView(true);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    // ファイルサイズチェック（セキュリティ対策）
    if (file.size > MAX_FILE_SIZE_BYTES) {
      setErrorMsg(`ファイルサイズが大きすぎます（上限: ${MAX_FILE_SIZE_MB}MB）。`);
      return;
    }
    
    // 新しいファイル読み込み時に設定をリセット
    resetSettings();
    
    setIsProcessing(true); 
    setProgress(5); 
    setErrorMsg(null);
    
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        const allPoints = await processData(json, setProgress);
        setRawPoints(allPoints);
        
        const years = [...new Set(allPoints.filter(p => p.year > 2000).map(p => p.year))].sort((a, b) => b - a);
        setAvailableYears(years);
        if (years.length > 0) {
          setSelectedYearStart(years[0]);
          setSelectedYearEnd(years[0]);
        }
        // 初回ヒントを表示
        setShowInitialHints(true);
        // 5秒後にヒントを非表示
        setTimeout(() => setShowInitialHints(false), 5000);
      } catch (err) { 
        setErrorMsg((err as Error).message); 
      } finally { 
        setIsProcessing(false); 
        setProgress(100); 
      }
    };
    reader.readAsText(file);
  };

  // --- Demo Mode Handler ---
  const handleLoadDemo = async () => {
    // デモ読み込み時に設定をリセット
    resetSettings();
    
    setIsDemoLoading(true);
    setErrorMsg(null);
    setProgress(5);
    
    try {
      let json: any;
      
      // DecompressionStreamがサポートされているか確認
      const supportsDecompression = typeof DecompressionStream !== 'undefined';
      
      if (supportsDecompression) {
        // 圧縮版を読み込み（gzip、拡張子は.binで配信）
        const response = await fetch('/demo-location-history.bin');
        if (!response.ok) {
          throw new Error('デモデータの読み込みに失敗しました');
        }
        setProgress(20);
        
        // gzip解凍
        const compressedData = await response.arrayBuffer();
        setProgress(30);
        
        const decompressedStream = new Response(compressedData).body!.pipeThrough(
          new DecompressionStream('gzip')
        );
        const decompressedResponse = new Response(decompressedStream);
        json = await decompressedResponse.json();
      } else {
        // フォールバック: 非圧縮版を読み込み
        const response = await fetch('/demo-location-history.json');
        if (!response.ok) {
          throw new Error('デモデータの読み込みに失敗しました');
        }
        setProgress(30);
        json = await response.json();
      }
      setProgress(50);
      
      const allPoints = await processData(json, (p) => setProgress(50 + p * 0.5));
      setRawPoints(allPoints);
      
      const years = [...new Set(allPoints.filter(p => p.year > 2000).map(p => p.year))].sort((a, b) => b - a);
      setAvailableYears(years);
      if (years.length > 0) {
        setSelectedYearStart(years[0]);
        setSelectedYearEnd(years[0]);
      }
      
      // 初回ヒントを表示
      setShowInitialHints(true);
      setTimeout(() => setShowInitialHints(false), 5000);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsDemoLoading(false);
      setProgress(100);
    }
  };

  // --- URL Parameter Demo Mode ---
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === 'true') {
      handleLoadDemo();
    }
  }, []);

  // --- Filtering & Sampling ---
  useEffect(() => {
    let filtered = rawPoints;
    if (selectedYearStart !== null && selectedYearEnd !== null) {
      filtered = rawPoints.filter(p => p.year >= selectedYearStart && p.year <= selectedYearEnd);
    }
    
    const autoSampling = Math.max(1, Math.floor(filtered.length / 3000));
    const finalSampling = Math.max(samplingRate, autoSampling);
    const sampled = filtered.filter((_, idx) => idx % finalSampling === 0);
    
    // Apply privacy obfuscation
    const privacyLevelData = PRIVACY_LEVELS.find(l => l.id === privacyLevel);
    const obfuscated = obfuscatePoints(sampled, privacyLevelData?.gridSize ?? 0);
    
    setPoints(obfuscated);
    setCurrentIndex(0);
    setIsPlaying(false);
    
    // Calculate bounds for the filtered data
    const bounds = calculateBounds(obfuscated);
    setDataBounds(bounds);
    
    if (obfuscated.length > 0 && mapInstance.current && !isWideView) {
      mapInstance.current.setView([obfuscated[0].lat, obfuscated[0].lng], 12);
    }
  }, [rawPoints, selectedYearStart, selectedYearEnd, samplingRate, isWideView, privacyLevel]);

  // --- Animation Loop ---
  useEffect(() => {
    if (isPlaying && currentIndex < points.length - 1) {
      // 拡大モード時は速度を制限（タイル読み込み対策）
      const effectiveSpeed = isWideView 
        ? playbackSpeed 
        : Math.min(playbackSpeed, maxSpeedFocusMode);
      
      const step = () => {
        setCurrentIndex(prev => {
          const next = prev + effectiveSpeed;
          if (next >= points.length - 1) { 
            setIsPlaying(false); 
            return points.length - 1; 
          }
          return next;
        });
        animationRef.current = requestAnimationFrame(step);
      };
      animationRef.current = requestAnimationFrame(step);
    } else if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
    }
    
    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [isPlaying, points.length, playbackSpeed, currentIndex, isWideView, maxSpeedFocusMode]);

  // --- Keyboard Shortcuts ---
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (points.length === 0) return;
      
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          if (currentIndex >= points.length - 1 && !isPlaying) {
            setCurrentIndex(0);
            setTimeout(() => setIsPlaying(true), 50);
          } else {
            setIsPlaying(prev => !prev);
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          setIsPlaying(false);
          setCurrentIndex(prev => Math.max(0, prev - Math.max(1, Math.floor(points.length / 100))));
          break;
        case 'ArrowRight':
          e.preventDefault();
          setIsPlaying(false);
          setCurrentIndex(prev => Math.min(points.length - 1, prev + Math.max(1, Math.floor(points.length / 100))));
          break;
        case 'Home':
          e.preventDefault();
          setIsPlaying(false);
          setCurrentIndex(0);
          break;
        case 'End':
          e.preventDefault();
          setIsPlaying(false);
          setCurrentIndex(points.length - 1);
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [points.length, currentIndex, isPlaying]);

  // --- Rendering Points on Map ---
  useEffect(() => {
    if (!mapInstance.current || points.length === 0 || !window.L) return;
    if (currentIndex >= points.length || currentIndex < 0) return;
    
    const L = window.L;
    const latlngs: [number, number][] = points
      .slice(0, currentIndex + 1)
      .filter(p => typeof p.lat === 'number' && typeof p.lng === 'number')
      .map(p => [p.lat, p.lng]);

    if (latlngs.length === 0) return;

    // Update or create polyline
    if (polylineRef.current) {
      polylineRef.current.setLatLngs(latlngs);
    } else {
      try {
        polylineRef.current = L.polyline(latlngs, { 
          color: '#3b82f6', 
          weight: 6, 
          opacity: 0.8, 
          lineJoin: 'round' 
        }).addTo(mapInstance.current);
      } catch (err) {
        console.error('Polyline creation error:', err);
        return;
      }
    }

    // Update or create marker
    const cp = points[currentIndex];
    if (!cp || typeof cp.lat !== 'number' || typeof cp.lng !== 'number') return;
    
    if (markerRef.current) {
      markerRef.current.setLatLng([cp.lat, cp.lng]);
    } else {
      try {
        const icon = L.divIcon({
          className: 'custom-div-icon',
          html: `<div style="background-color: #3b82f6; width: 22px; height: 22px; border-radius: 50%; border: 4px solid white; box-shadow: 0 0 20px rgba(59,130,246,0.6); animation: pulse 1.5s infinite;"></div>`,
          iconSize: [22, 22], 
          iconAnchor: [11, 11]
        });
        markerRef.current = L.marker([cp.lat, cp.lng], { icon }).addTo(mapInstance.current);
      } catch (err) {
        console.error('Marker creation error:', err);
        return;
      }
    }
    
    // Auto-panning: only if not in wide view (間引きパン + 長距離即座移動)
    if (isPlaying && !isWideView) {
      panThrottleRef.current++;
      const PAN_INTERVAL = 5; // 5フレームに1回パン
      
      if (panThrottleRef.current >= PAN_INTERVAL) {
        panThrottleRef.current = 0;
        const zoom = mapInstance.current.getZoom();
        const threshold = getPanThreshold(zoom);
        const prevPoint = prevPointRef.current;
        
        if (prevPoint) {
          const distance = calculateDistance(prevPoint.lat, prevPoint.lng, cp.lat, cp.lng);
          
          if (distance > threshold) {
            // 長距離移動: アニメーション無しで即座に移動
            mapInstance.current.setView([cp.lat, cp.lng], zoom, { animate: false });
          } else {
            // 通常移動: パン
            mapInstance.current.panTo([cp.lat, cp.lng], { animate: false });
          }
        } else {
          mapInstance.current.panTo([cp.lat, cp.lng], { animate: false });
        }
      }
      prevPointRef.current = cp;
    }
  }, [currentIndex, points, isWideView, isPlaying]);

  // --- Tile Preloading ---
  useEffect(() => {
    if (isPlaying && currentIndex < points.length - 1 && !isWideView && mapInstance.current) {
      // 先読み: 現在位置から最大50ステップ先のポイントをプリロード
      const lookAhead = Math.min(playbackSpeed * 10, 50);
      const futurePoints = points.slice(
        currentIndex, 
        Math.min(currentIndex + lookAhead, points.length)
      );
      
      if (futurePoints.length > 0) {
        const zoom = mapInstance.current.getZoom();
        preloadTilesForPoints(futurePoints, zoom, mapTheme);
      }
    }
  }, [currentIndex, isPlaying, isWideView, playbackSpeed, points, mapTheme]);

  const handleBackToUpload = () => {
    setRawPoints([]);
    setPoints([]);
    setShowSettings(false);
    setIsPlaying(false);
    setCurrentIndex(0);
    // マップからポリラインとマーカーを削除
    if (polylineRef.current && mapInstance.current) {
      mapInstance.current.removeLayer(polylineRef.current);
      polylineRef.current = null;
    }
    if (markerRef.current && mapInstance.current) {
      mapInstance.current.removeLayer(markerRef.current);
      markerRef.current = null;
    }
    // マップを日本中心にリセット
    if (mapInstance.current) {
      mapInstance.current.setView([36.2048, 138.2529], 5, { animate: true });
    }
  };

  const handleShare = () => {
    // シェア時は全軌跡を表示するため、再生位置を最後に移動
    if (points.length > 0) {
      setIsPlaying(false);
      setCurrentIndex(points.length - 1);
    }
    // シェアモーダルを表示
    setShowShareModal(true);
  };

  const handleToggleStats = () => {
    setShowStats(!showStats);
  };

  const handleSeek = (index: number) => {
    setIsPlaying(false);
    setCurrentIndex(index);
  };

  // --- Recording Handlers ---
  const pendingRecordingRef = useRef(false);
  
  const handleRecordClick = () => {
    if (recorder.status === 'recording') {
      recorder.stopRecording();
    } else if (recorder.status === 'ready') {
      // 録画準備完了時はプライバシー確認プロンプトを表示
      setShowRecordingPrivacyPrompt(true);
    } else {
      // ダウンロードが必要な場合、完了後に録画開始フラグを立てる
      pendingRecordingRef.current = true;
      recorder.requestRecording();
    }
  };

  const handleRecordingConfirm = () => {
    setShowRecordingPrivacyPrompt(false);
    // 最後の位置にいる場合は最初に戻してから録画開始
    if (currentIndex >= points.length - 1) {
      setCurrentIndex(0);
      setTimeout(() => {
        recorder.startRecording();
        setIsPlaying(true);
      }, 100);
    } else {
      recorder.startRecording();
      // 録画開始と同時に再生も開始
      if (!isPlaying) {
        setIsPlaying(true);
      }
    }
  };

  // ダウンロード完了後、自動的にプライバシー確認プロンプトを表示
  useEffect(() => {
    if (recorder.status === 'ready' && pendingRecordingRef.current && points.length > 0) {
      pendingRecordingRef.current = false;
      // 少し遅延を入れてUIが更新されてから開始
      const timer = setTimeout(() => {
        setShowRecordingPrivacyPrompt(true);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [recorder.status]);

  // 録画中に再生が終了したら録画も停止
  useEffect(() => {
    if (recorder.status === 'recording' && !isPlaying && currentIndex >= points.length - 1) {
      recorder.stopRecording();
    }
  }, [isPlaying, currentIndex, points.length, recorder.status]);

  return (
    <div className="flex flex-col h-screen bg-gray-50 overflow-hidden font-sans select-none">
      {/* Recording Container - includes header and map */}
      <div ref={mapContainerRef} className="relative flex-1 w-full h-full flex flex-col">
        {/* Timestamp Display - included in recording */}
        {points.length > 0 && (
          <TimestampHeader
            currentPoint={points[currentIndex] || null}
            currentIndex={currentIndex}
            totalPoints={points.length}
            selectedYear={
              selectedYearStart === null || selectedYearEnd === null
                ? 'all'
                : selectedYearStart === selectedYearEnd
                ? selectedYearStart.toString()
                : `${selectedYearStart}-${selectedYearEnd}`
            }
            showCoordinates={showCoordinates}
            onYearFilterClick={() => setShowYearFilter(true)}
            showInitialHint={showInitialHints}
          />
        )}

        {/* Map Container */}
        <div ref={mapRef} className="flex-1 relative z-0" />
        
        {/* MiniMap - 追従モード時のみ表示 */}
        {points.length > 0 && !isWideView && (
          <MiniMap
            points={points}
            currentIndex={currentIndex}
            bounds={dataBounds}
            mapTheme={mapTheme}
            isVisible={!isWideView}
          />
        )}
        
        {/* Recording Overlay */}
        <RecordingOverlay
          isRecording={recorder.status === 'recording'}
          isProcessing={recorder.status === 'processing'}
          elapsedTime={recorder.elapsedTime}
          maxDuration={30}
          frameCount={recorder.frameCount}
          processingProgress={recorder.processingProgress}
          onStop={recorder.stopRecording}
          onCancel={recorder.cancelRecording}
        />
      </div>

      <YearFilterModal
        isOpen={showYearFilter}
        onClose={() => setShowYearFilter(false)}
        selectedYearStart={selectedYearStart}
        selectedYearEnd={selectedYearEnd}
        availableYears={availableYears}
        onYearRangeChange={(start, end) => {
          setSelectedYearStart(start);
          setSelectedYearEnd(end);
        }}
      />

      <SettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        mapTheme={mapTheme}
        onThemeChange={setMapTheme}
        onReset={handleBackToUpload}
        onResetSettings={resetSettings}
        showCoordinates={showCoordinates}
        onCoordinatesToggle={setShowCoordinates}
        onOpenZoomSettings={() => { setShowSettings(false); setShowZoomSettings(true); }}
        privacyLevel={privacyLevel}
        onOpenPrivacySettings={() => { setShowSettings(false); setShowPrivacyModal(true); }}
        regionPreset={regionPreset}
        onOpenRegionSettings={() => { setShowSettings(false); setShowRegionSettings(true); }}
      />

      <ZoomSettingsModal
        isOpen={showZoomSettings}
        onClose={() => setShowZoomSettings(false)}
        focusZoomLevel={focusZoomLevel}
        onZoomLevelChange={setFocusZoomLevel}
        maxSpeedFocusMode={maxSpeedFocusMode}
        onMaxSpeedChange={setMaxSpeedFocusMode}
        onBackToSettings={() => { setShowZoomSettings(false); setShowSettings(true); }}
      />

      <RegionSettingsModal
        isOpen={showRegionSettings}
        onClose={() => setShowRegionSettings(false)}
        regionPreset={regionPreset}
        onRegionPresetChange={setRegionPreset}
        onBackToSettings={() => { setShowRegionSettings(false); setShowSettings(true); }}
      />

      <HelpModal
        isOpen={showHelp}
        onClose={() => setShowHelp(false)}
        onOpenDiagnostics={() => { setShowHelp(false); setShowDiagnostics(true); }}
      />

      <DiagnosticsModal
        isOpen={showDiagnostics}
        onClose={() => setShowDiagnostics(false)}
      />

      <PrivacyLevelModal
        isOpen={showPrivacyModal}
        onClose={() => setShowPrivacyModal(false)}
        currentLevel={privacyLevel}
        onLevelChange={setPrivacyLevel}
        onBackToSettings={() => { setShowPrivacyModal(false); setShowSettings(true); }}
      />

      <RecordingPrivacyPrompt
        isOpen={showRecordingPrivacyPrompt}
        onClose={() => setShowRecordingPrivacyPrompt(false)}
        currentLevel={privacyLevel}
        onLevelChange={setPrivacyLevel}
        onConfirm={handleRecordingConfirm}
      />

      <ControllerHUD
        points={points}
        currentIndex={currentIndex}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
        selectedYear={
          selectedYearStart === null || selectedYearEnd === null
            ? 'all'
            : selectedYearStart === selectedYearEnd
            ? selectedYearStart.toString()
            : `${selectedYearStart}-${selectedYearEnd}`
        }
        isProcessing={isProcessing}
        progress={progress}
        errorMsg={errorMsg}
        onFileUpload={handleFileUpload}
        onPlayPause={() => setIsPlaying(!isPlaying)}
        onSeek={handleSeek}
        onSpeedChange={setPlaybackSpeed}
        isWideView={isWideView}
        onToggleWideView={() => setIsWideView(!isWideView)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenHelp={() => setShowHelp(true)}
        onFocusCurrent={focusOnCurrent}
        onBackToUpload={handleBackToUpload}
        onShare={handleShare}
        onRecord={handleRecordClick}
        onToggleStats={handleToggleStats}
        isRecording={recorder.status === 'recording'}
        showInitialHints={showInitialHints}
        onLoadDemo={handleLoadDemo}
        isDemoLoading={isDemoLoading}
        onOpenDiagnostics={() => setShowDiagnostics(true)}
      />

      {/* FFmpeg Download Modal */}
      <FFmpegDownloadModal
        isOpen={recorder.status === 'need-download'}
        onClose={recorder.cancelDownload}
        onConfirm={recorder.confirmDownload}
        isDownloading={recorder.downloadPhase !== 'confirm'}
        downloadProgress={recorder.downloadProgress}
        phase={recorder.downloadPhase}
      />

      {/* Export Modal */}
      <ExportModal
        isOpen={recorder.status === 'done'}
        outputBlob={recorder.outputBlob}
        format="mp4"
        onClose={recorder.reset}
        onDownload={recorder.downloadVideo}
        onShare={recorder.shareVideo}
      />

      {/* Share Modal */}
      <ShareModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        points={points}
        stats={stats}
        yearRange={yearRange}
        mapTheme={mapTheme}
        privacyLevel={privacyLevel}
        mapContainerRef={mapContainerRef}
      />

      {/* Stats Card Overlay */}
      {showStats && points.length > 0 && (
        <div className="absolute top-20 right-4 z-[1000] w-80 max-w-[calc(100vw-2rem)]">
          <StatsCard
            stats={stats}
            yearRange={yearRange}
            onShare={() => {
              setShowStats(false);
              setShowShareModal(true);
            }}
          />
        </div>
      )}

      {/* Copyright Footer */}
      {points.length > 0 && (
        <div className="absolute bottom-2 left-0 right-0 z-[999] pointer-events-none">
          <p className="text-center text-[10px] text-gray-400 font-medium opacity-70">
            © 2025 VEMI.jp
          </p>
        </div>
      )}

      <style>{`
        @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.3); opacity: 0.8; } }
        .leaflet-container { background-color: #f8fafc; }
        input[type='range']::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 32px; height: 32px; background: #3b82f6; border: 6px solid white; border-radius: 50%; shadow: 0 10px 30px rgba(59, 130, 246, 0.4); }
        .custom-div-icon { background: transparent !important; border: none !important; }
        .leaflet-control-attribution { font-size: 10px !important; background: rgba(255, 255, 255, 0.7) !important; padding: 2px 5px !important; }
      `}</style>
    </div>
  );
};

export default App;
