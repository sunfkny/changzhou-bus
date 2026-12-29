let loading: Promise<void> | undefined;

export function loadAMap(): Promise<void> {
  if (loading) return loading;
  if (window.AMap?.Map) return Promise.resolve();

  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(fail, 12000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error("地图加载失败"));
    }
    script.async = true;
    script.src =
      "https://webapi.amap.com/maps?v=2.0&key=95a273969365aef06b70c7fa84375718";
    script.onerror = fail;
    script.onload = () => {
      if (!window.AMap?.Map) return fail();
      window.clearTimeout(timer);
      resolve();
    };
    document.head.appendChild(script);
  }).finally(() => {
    loading = undefined;
  });
  return loading;
}
