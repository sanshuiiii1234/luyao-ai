import React, { useEffect, useRef } from 'react';
import { WebView as RNWebView } from 'react-native-webview';

// react-native-webview 的 props 类型在 TS 6 下会收缩成 never，与 LiveSheet 一致放宽
const WebView = RNWebView as unknown as React.ForwardRefExoticComponent<any>;

interface Props {
  /** 当前颜色 HEX，如 #D64C77 */
  value: string;
  onChange: (hex: string) => void;
  height?: number;
}

const WHEEL_SIZE = 220;

function wheelHtml(initial: string): string {
  // 自包含 HTML Canvas 色轮 + 明度滑块，避免新增原生依赖；HEX 已规范化，安全内联。
  return `<!doctype html><html><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<style>
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body{margin:0;padding:0;background:transparent;overflow:hidden;touch-action:none;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  .wrap{width:220px;padding:4px 0 0;display:flex;flex-direction:column;align-items:center;gap:10px}
  canvas{display:block;touch-action:none}
  #wheel{width:220px;height:220px;border-radius:50%}
  #value{width:220px;height:18px;border-radius:9px;border:1px solid rgba(120,120,120,.35)}
  .preview{width:220px;display:flex;align-items:center;gap:8px;font-size:12px;color:#8A6A75}
  #chip{width:22px;height:22px;border-radius:6px;border:1px solid rgba(0,0,0,.15)}
  #hex{font-variant-numeric:tabular-nums;letter-spacing:.5px}
</style></head><body><div class="wrap">
<canvas id="wheel" width="220" height="220"></canvas>
<canvas id="value" width="220" height="18"></canvas>
<div class="preview"><div id="chip"></div><span id="hex"></span></div>
</div><script>
(function(){
  var SIZE=220, R=110, CX=110, CY=110;
  var wheel=document.getElementById('wheel'), wctx=wheel.getContext('2d');
  var bar=document.getElementById('value'), bctx=bar.getContext('2d');
  var chip=document.getElementById('chip'), hexEl=document.getElementById('hex');
  var h=340, s=0.6, v=1, suppress=false;

  function hsvToRgb(hh,ss,vv){
    var c=vv*ss, x=c*(1-Math.abs((hh/60)%2-1)), m=vv-c, r=0,g=0,b=0;
    if(hh<60){r=c;g=x;} else if(hh<120){r=x;g=c;} else if(hh<180){g=c;b=x;}
    else if(hh<240){g=x;b=c;} else if(hh<300){r=x;b=c;} else {r=c;b=x;}
    return [Math.round((r+m)*255),Math.round((g+m)*255),Math.round((b+m)*255)];
  }
  function toHex(rgb){
    return '#'+rgb.map(function(n){return ('0'+Math.max(0,Math.min(255,n)).toString(16)).slice(-2);}).join('').toUpperCase();
  }
  function hexToHsv(hex){
    var t=hex.replace('#','');
    if(t.length===3) t=t[0]+t[0]+t[1]+t[1]+t[2]+t[2];
    var r=parseInt(t.slice(0,2),16)/255, g=parseInt(t.slice(2,4),16)/255, b=parseInt(t.slice(4,6),16)/255;
    var mx=Math.max(r,g,b), mn=Math.min(r,g,b), d=mx-mn, hh=0;
    if(d>0){
      if(mx===r) hh=60*(((g-b)/d)%6);
      else if(mx===g) hh=60*((b-r)/d+2);
      else hh=60*((r-g)/d+4);
      if(hh<0) hh+=360;
    }
    return [hh, mx===0?0:d/mx, mx];
  }
  function emit(){
    if(suppress) return;
    var hex=toHex(hsvToRgb(h,s,v));
    chip.style.background=hex; hexEl.textContent=hex;
    if(window.ReactNativeWebView && window.ReactNativeWebView.postMessage){
      window.ReactNativeWebView.postMessage(JSON.stringify({hex:hex}));
    }
  }
  function drawWheel(){
    var img=wctx.createImageData(SIZE,SIZE), d=img.data;
    for(var y=0;y<SIZE;y++){
      for(var x=0;x<SIZE;x++){
        var dx=x-CX, dy=y-CY, dist=Math.sqrt(dx*dx+dy*dy), idx=(y*SIZE+x)*4;
        if(dist<=R){
          var hh=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
          var rgb=hsvToRgb(hh, dist/R, Math.max(0.18,v));
          d[idx]=rgb[0]; d[idx+1]=rgb[1]; d[idx+2]=rgb[2];
          d[idx+3]=Math.round(Math.min(1,(R-dist)/2)*255);
        }
      }
    }
    wctx.putImageData(img,0,0);
    var ang=h*Math.PI/180, px=CX+Math.cos(ang)*s*R, py=CY+Math.sin(ang)*s*R;
    var cur=toHex(hsvToRgb(h,s,v));
    wctx.beginPath(); wctx.arc(px,py,8,0,Math.PI*2);
    wctx.lineWidth=3; wctx.strokeStyle='#FFFFFF'; wctx.stroke();
    wctx.beginPath(); wctx.arc(px,py,5,0,Math.PI*2);
    wctx.fillStyle=cur; wctx.fill();
    wctx.lineWidth=1; wctx.strokeStyle='rgba(0,0,0,.35)'; wctx.stroke();
    chip.style.background=cur; hexEl.textContent=cur;
  }
  function drawBar(){
    var grad=bctx.createLinearGradient(0,0,bar.width,0);
    for(var i=0;i<=10;i++){
      var vv=0.12+0.88*i/10;
      grad.addColorStop(i/10,toHex(hsvToRgb(h,s,vv)));
    }
    bctx.clearRect(0,0,bar.width,bar.height);
    bctx.fillStyle=grad; bctx.fillRect(0,0,bar.width,bar.height);
    var pos=(v-0.12)/0.88*bar.width;
    bctx.fillStyle='#FFFFFF'; bctx.fillRect(pos-3,0,6,bar.height);
    bctx.strokeStyle='rgba(0,0,0,.45)'; bctx.lineWidth=1;
    bctx.strokeRect(pos-3,0,6,bar.height);
  }
  function redraw(){ drawWheel(); drawBar(); }
  function pickWheel(e){
    var rect=wheel.getBoundingClientRect();
    var cx=(e.touches?e.touches[0].clientX:e.clientX)-rect.left;
    var cy=(e.touches?e.touches[0].clientY:e.clientY)-rect.top;
    var dx=cx-rect.width/2, dy=cy-rect.height/2;
    h=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
    s=Math.min(1,Math.sqrt(dx*dx+dy*dy)/(rect.width/2));
    redraw(); emit();
  }
  function pickBar(e){
    var rect=bar.getBoundingClientRect();
    var x=(e.touches?e.touches[0].clientX:e.clientX)-rect.left;
    v=0.12+0.88*Math.max(0,Math.min(1,x/rect.width));
    redraw(); emit();
  }
  function bind(el,fn){
    el.addEventListener('touchstart',function(e){e.preventDefault();fn(e);},{passive:false});
    el.addEventListener('touchmove',function(e){e.preventDefault();fn(e);},{passive:false});
    el.addEventListener('mousedown',function(e){e.preventDefault();fn(e)});
    el.addEventListener('mousemove',function(e){if(e.buttons===1)fn(e)});
  }
  bind(wheel,pickWheel); bind(bar,pickBar);
  window.setColor=function(hex){
    var parsed=hexToHsv(hex);
    suppress=true;
    h=parsed[0]; s=parsed[1]; v=Math.max(0.12,parsed[2]);
    redraw(); suppress=false;
  };
  window.setColor('${initial}');
})();
</script></body></html>`;
}

export function ColorWheel({ value, onChange, height = 292 }: Props) {
  const ref = useRef<any>(null);
  const lastEmitted = useRef<string>('');
  const html = useRef<string>(wheelHtml(value));

  useEffect(() => {
    const upper = value.toUpperCase();
    if (upper !== lastEmitted.current) {
      ref.current?.injectJavaScript(`window.setColor && window.setColor('${upper}'); true;`);
    }
  }, [value]);

  return (
    <WebView
      ref={ref}
      source={{ html: html.current }}
      style={{ height, width: '100%', backgroundColor: 'transparent' }}
      scrollEnabled={false}
      javaScriptEnabled
      originWhitelist={['*']}
      onLoadEnd={() => ref.current?.injectJavaScript(`window.setColor && window.setColor('${value.toUpperCase()}'); true;`)}
      onMessage={(event: any) => {
        try {
          const data = JSON.parse(event.nativeEvent.data) as { hex?: string };
          if (data.hex && /^#[0-9A-Fa-f]{6}$/.test(data.hex)) {
            const upper = data.hex.toUpperCase();
            lastEmitted.current = upper;
            onChange(upper);
          }
        } catch {
          // 忽略非预期消息
        }
      }}
    />
  );
}
