import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { globalState } from './state.js';

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "12:04" since the call began, ticking once a second while the component is on screen. */
export function useCallElapsed() {
  const now = ref(Date.now());
  let timer = null;
  onMounted(() => {
    timer = setInterval(() => (now.value = Date.now()), 1000);
  });
  onBeforeUnmount(() => clearInterval(timer));
  return computed(() => {
    const started = globalState.call.startedAt;
    return started ? formatElapsed(now.value - started) : '';
  });
}
