import { onBeforeUnmount, ref } from 'vue';
import { CouponClient, errorText, StaleContext } from './client';

export function usePage(client: CouponClient) {
  const busy = ref(false);
  const error = ref('');
  const notice = ref('');
  let generation = 0;
  let disposed = false;
  const cancel = () => {
    generation++;
    busy.value = false;
    error.value = '';
    notice.value = '';
  };
  const off = client.onInvalidate(cancel);
  onBeforeUnmount(() => {
    disposed = true;
    cancel();
    off();
  });
  const token = () => {
    const current = generation;
    const revision = client.state.revision;
    return () => {
      if (disposed || current !== generation) throw new StaleContext();
      client.guard(revision);
    };
  };
  async function run(fn: (guard: () => void) => Promise<void>) {
    if (busy.value) return;
    const guard = token();
    busy.value = true;
    error.value = '';
    notice.value = '';
    try {
      await fn(guard);
      guard();
    } catch (e) {
      try {
        guard();
        error.value = errorText(e);
      } catch {
        /* obsolete request */
      }
    } finally {
      try {
        guard();
        busy.value = false;
      } catch {
        /* a newer request owns the state */
      }
    }
  }
  return { busy, error, notice, run, cancel, token };
}
