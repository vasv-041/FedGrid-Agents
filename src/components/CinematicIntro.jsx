import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import CinematicDriveAudio from '../utils/cinematicDriveAudio';
import AssetBoundary from './AssetBoundary';
import '../styles/cinematic.css';

const IntroCanvas = lazy(() => import('../scene/IntroCanvas'));

const PHASE_LABEL = {
  arrival: 'Arrival',
  parking: 'Parking',
  exit: 'Driver exits',
  charging: 'Connecting the charger',
  shock: 'Energy burst',
};

export default function CinematicIntro({ reducedMotion, onEnterGrid, onSkipIntro }) {
  const audio = useRef(null);
  const mounted = useRef(false);
  const [take, setTake] = useState(0);
  const [phase, setPhase] = useState('loading');
  const [soundOn, setSoundOn] = useState(false);

  useEffect(() => {
    mounted.current = true;
    audio.current = new CinematicDriveAudio();
    return () => {
      mounted.current = false;
      audio.current.dispose();
      audio.current = null;
    };
  }, []);

  const enableAudio = useCallback(async () => {
    const engine = audio.current;
    if (await engine?.enable() && mounted.current && audio.current === engine) setSoundOn(true);
  }, []);

  const handlePhase = useCallback((nextPhase) => {
    setPhase(nextPhase);
    if (nextPhase === 'shock') audio.current?.cue('shock');
    if (nextPhase === 'title') audio.current?.cue('title');
    if (nextPhase === 'arrival' && audio.current && !audio.current.context) enableAudio();
  }, [enableAudio]);

  function toggleSound() {
    if (soundOn) {
      audio.current?.mute();
      setSoundOn(false);
    } else {
      enableAudio();
    }
  }

  function replay() {
    setPhase('loading');
    audio.current?.update(6, 0);
    setTake((value) => value + 1);
  }

  const showBrand = phase === 'title' || phase === 'complete';
  return (
    <section className="cinematic" role="dialog" aria-modal="true" aria-label="FedGrid Agents introduction">
      <div className="cinematic-stage">
        <AssetBoundary key={take} fallback={<div className="cinematic-message" role="status">The 3D scene could not load.</div>}>
          <Suspense fallback={null}>
            <IntroCanvas reducedMotion={reducedMotion} onPhase={handlePhase} audio={audio} />
          </Suspense>
        </AssetBoundary>
      </div>
      <header className="cinematic-controls">
        {!reducedMotion && (
          <>
            <button type="button" onClick={toggleSound} aria-pressed={soundOn}>
              {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />} Sound
            </button>
            <button type="button" onClick={replay}><RotateCcw size={16} /> Replay</button>
          </>
        )}
        <button type="button" onClick={onSkipIntro}>Skip intro</button>
      </header>
      {phase === 'shock' && <div className="cinematic-charge-flash" aria-hidden="true" />}
      {showBrand && (
        <div className={`cinematic-brand ${reducedMotion ? 'is-still' : ''}`}>
          <h1 aria-label="FedGrid Agents"><span>FEDGRID</span><span>AGENTS</span></h1>
          <p>Energy in Motion.</p>
        </div>
      )}
      <footer className="cinematic-footer">
        {PHASE_LABEL[phase] || phase === 'loading' ? (
          <div className="cinematic-status">
            <span className="cinematic-status-dot" aria-hidden="true" />
            <span role="status">{PHASE_LABEL[phase] || 'Loading 3D scene'}</span>
          </div>
        ) : null}
        {phase === 'complete' && <button type="button" onClick={onEnterGrid}>Enter the live grid <ArrowRight size={17} /></button>}
      </footer>
    </section>
  );
}
