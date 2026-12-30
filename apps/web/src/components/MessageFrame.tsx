import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildSrcDoc } from '../utils/messageFrame';

/**
 * Email HTML in a sandboxed iframe: scripts never run, and the CSP inside
 * blocks remote loads. It fills its container, or with `fitContent` grows to
 * its content so that messages can be stacked in one scrolling page.
 */
export function MessageFrame({
  html,
  allowImages,
  fitContent = false,
}: {
  html: string;
  allowImages: boolean;
  fitContent?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const srcDoc = useMemo(
    () => buildSrcDoc(html, allowImages, fitContent),
    [html, allowImages, fitContent],
  );

  const measure = useCallback(() => {
    const root = ref.current?.contentDocument?.documentElement;
    if (!root) return;
    // Leave room for a horizontal scrollbar under content wider than the pane.
    const scrollbar = root.scrollWidth > root.clientWidth ? 18 : 0;
    setHeight(Math.ceil(root.getBoundingClientRect().height) + scrollbar);
  }, []);

  // Text rewraps when the pane changes width. Height changes are ignored: they
  // are our own, and content sized in vh would otherwise grow without end.
  useEffect(() => {
    const frame = ref.current;
    if (!fitContent || !frame) return;
    let width = frame.clientWidth;
    const observer = new ResizeObserver(() => {
      if (frame.clientWidth === width) return;
      width = frame.clientWidth;
      measure();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [fitContent, measure]);

  const onLoad = () => {
    measure();
    // Images without fixed dimensions change the height as they arrive.
    ref.current?.contentDocument?.addEventListener('load', measure, true);
  };

  return (
    <iframe
      ref={ref}
      title="message body"
      srcDoc={srcDoc}
      // Measuring needs same-origin access. That is safe only because scripts
      // stay disabled: never add allow-scripts next to allow-same-origin.
      sandbox={`allow-popups allow-popups-to-escape-sandbox${fitContent ? ' allow-same-origin' : ''}`}
      onLoad={fitContent ? onLoad : undefined}
      style={{
        display: 'block',
        width: '100%',
        height: fitContent ? height : '100%',
        border: 'none',
      }}
    />
  );
}
