import React, { Component, useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';

export function SceneRendered({ onReady }) {
  const reported = useRef(false);
  const frame = useRef(null);
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    reported.current = false;
  }, []);
  useFrame(({ gl }) => {
    if (!onReady || reported.current || gl.info.render.calls === 0 || gl.getContext().isContextLost()) return;
    reported.current = true;
    frame.current = requestAnimationFrame(() => {
      if (!gl.getContext().isContextLost()) onReady();
    });
  });
  return null;
}

export function SceneUnavailable({ onError, message = 'WebGL is unavailable in this browser.' }) {
  useEffect(() => { onError?.(message); }, [message, onError]);
  return <div role="alert" className="callout callout-danger">{message}</div>;
}

export class SceneErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    return this.state.error
      ? <SceneUnavailable message={this.state.error.message || 'The 3D scene could not render.'} onError={this.props.onError} />
      : this.props.children;
  }
}
