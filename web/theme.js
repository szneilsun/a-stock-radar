const modes = {
  auto: { label: '自动', icon: 'Monitor' },
  light: { label: '浅色', icon: 'Sun' },
  dark: { label: '深色', icon: 'Moon' },
};
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const validMode = (value) => (Object.hasOwn(modes, value) ? value : 'auto');
const mode = Vue.ref(validMode(localStorage.radarTheme));
const systemDark = Vue.ref(systemTheme.matches);
const darkTheme = Vue.computed(() => (mode.value === 'auto' ? systemDark.value : mode.value === 'dark'));
Vue.watchEffect(
  () => {
    document.documentElement.dataset.theme = darkTheme.value ? 'dark' : 'light';
  },
  { flush: 'sync' },
);
// Embedded browsers can pin their own appearance instead of reporting macOS changes.
const localMac = ['localhost', '127.0.0.1'].includes(location.hostname) && /Mac/.test(navigator.platform);
let appearanceRequest;
async function syncAppearance() {
  appearanceRequest?.abort();
  if (mode.value !== 'auto' || document.hidden) return;
  let dark = systemTheme.matches;
  if (localMac) {
    const request = (appearanceRequest = new AbortController());
    const timeout = setTimeout(() => request.abort(), 2000);
    try {
      const response = await fetch('/api/appearance', { cache: 'no-store', signal: request.signal });
      const theme = response.ok ? (await response.json()).theme : null;
      if (theme === 'dark' || theme === 'light') dark = theme === 'dark';
    } catch {
      // Use the browser preference when the local service cannot read the OS setting.
    } finally {
      clearTimeout(timeout);
    }
    if (appearanceRequest !== request) return;
    appearanceRequest = null;
  }
  if (mode.value === 'auto') systemDark.value = dark;
}
if (systemTheme.addEventListener) systemTheme.addEventListener('change', syncAppearance);
else systemTheme.addListener(syncAppearance);
document.addEventListener('visibilitychange', syncAppearance);
window.addEventListener('focus', syncAppearance);
window.addEventListener('pageshow', syncAppearance);
Vue.watch(mode, syncAppearance, { immediate: true, flush: 'sync' });
setInterval(() => {
  if (mode.value === 'auto' && !document.hidden && !appearanceRequest) syncAppearance();
}, 3000);
window.addEventListener('storage', (event) => {
  if (event.key === 'radarTheme' || event.key === null) mode.value = validMode(event.newValue);
});
const themeControl = {
  data: () => ({ modes }),
  computed: {
    mode: {
      get: () => mode.value,
      set(value) {
        localStorage.radarTheme = value;
        mode.value = value;
      },
    },
    maColors: () =>
      darkTheme.value
        ? { 5: '#ffb853', 10: '#cb9bff', 15: '#4fdcc6', 20: '#65baff' }
        : { 5: '#a45600', 10: '#8740c2', 15: '#00746b', 20: '#006cb8' },
  },
};

// Preserve series data, gradients and formatter callbacks when changing the palette.
function chartAppearance(option) {
  const dark = darkTheme.value;
  const text = dark ? '#c6d1de' : '#526174',
    line = dark ? '#374454' : '#e0e6ed';
  const surface = dark ? '#191e28' : '#ffffff';
  const map = (value, fn) => (Array.isArray(value) ? value.map(fn) : fn(value));
  const out = { ...option, darkMode: dark, textStyle: { ...option.textStyle, color: text } };
  for (const key of ['xAxis', 'yAxis']) {
    if (!option[key]) continue;
    out[key] = map(option[key], (axis) => {
      const label = { ...axis.axisLabel };
      if (typeof label.color !== 'function') label.color = text;
      if (label.backgroundColor) label.backgroundColor = surface + 'e6';
      return {
        ...axis,
        axisLabel: label,
        axisLine: { ...axis.axisLine, lineStyle: { ...axis.axisLine?.lineStyle, color: line } },
        splitLine: { ...axis.splitLine, lineStyle: { ...axis.splitLine?.lineStyle, color: line } },
      };
    });
  }
  if (option.grid) out.grid = map(option.grid, (g) => ({ ...g, borderColor: line }));
  if (option.title) out.title = map(option.title, (t) => ({ ...t, textStyle: { ...t.textStyle, color: text } }));
  if (option.legend)
    out.legend = map(option.legend, (l) => ({
      ...l,
      textStyle: { color: text },
      pageTextStyle: { color: text },
      pageIconColor: text,
    }));
  if (option.dataZoom)
    out.dataZoom = map(option.dataZoom, (z) => ({ ...z, textStyle: { color: text }, borderColor: line }));
  if (option.tooltip)
    out.tooltip = {
      ...option.tooltip,
      backgroundColor: '#152234',
      borderColor: '#60748a',
      textStyle: { ...option.tooltip.textStyle, color: '#fff' },
    };
  if (option.series)
    out.series = map(option.series, (s) => {
      if (s.type === 'candlestick')
        return {
          ...s,
          itemStyle: { ...s.itemStyle, color: surface, borderWidth: 1.4, borderColor: dark ? '#ff6672' : '#ed1735' },
        };
      if (s.type === 'treemap') return { ...s, itemStyle: { ...s.itemStyle, borderColor: surface } };
      if (s.label?.position === 'top') return { ...s, label: { ...s.label, color: text } };
      return s;
    });
  return out;
}
