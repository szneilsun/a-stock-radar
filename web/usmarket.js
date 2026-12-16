// US shares reuse the same chart, paging and quote presentation as HK shares.
let usRequest = null;
function fetchUSMarket(force = false) {
  if (!usRequest) usRequest = api('usmarket' + (force ? '?refresh=1' : '')).finally(() => { usRequest = null; });
  return usRequest;
}
const usMarket = {
  ...hongKongMarket,
  data: () => ({...hongKongMarket.data(), sort:'totalCap'}),
  watch: {
    ...hongKongMarket.watch,
    auto(enabled) { if (enabled) this.autoRefresh(); },
  },
  mounted() {
    this.refresh();
    // US sessions must not depend on the A-share trading clock. Bypass the
    // chart cache on each poll so this has the same freshness as manual refresh.
    this.timer = setInterval(() => this.autoRefresh(), 60000);
    this.visibilityHandler = () => this.autoRefresh();
    document.addEventListener('visibilitychange', this.visibilityHandler);
  },
  beforeUnmount() {
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    ++this.detailSequence; // Ignore a detail response arriving after navigation away.
  },
  computed: {
    ...hongKongMarket.computed,
    detailFields() { return this.detailQuote.instrumentType==='index' ? [['open','今开'],['high','最高'],['low','最低']] : [['open','今开'],['high','最高'],['low','最低'],['volume','成交量'],['totalCap','总市值']]; },
    traded() { return this.available.filter(r => Number.isFinite(r.pct)); },
    marketCap() { return this.available.reduce((sum,r) => sum + (r.totalCap > 0 ? r.totalCap : 0), 0); },
    heatRows() {
      const groups = new Map();
      for (const r of this.traded.filter(r => r.totalCap > 0)) {
        const name = r.sector || '未分类';
        if (!groups.has(name)) groups.set(name, {name, amount:0, totalPct:0, count:0});
        const g = groups.get(name); g.amount += r.totalCap; g.totalPct += r.pct; g.count++;
      }
      return [...groups.values()].map(g=>({...g,pct:g.totalPct/g.count})).sort((a,b)=>b.amount-a.amount);
    },
    heatmap() {
      const option = hongKongMarket.computed.heatmap.call(this);
      option.tooltip.formatter = ({data:d}) => `${d.name} · ${d.count} 只股票\n等权涨跌幅 ${pct(d.pct)}\n市值 ${money(d.value)} 美元`;
      return option;
    },
    histogram() {
      const option = hongKongMarket.computed.histogram.call(this);
      option.tooltip.formatter = p => `${p.name}%：${p.value} 只股票`;
      return option;
    },
    rows() {
      const q = this.query.trim().toLowerCase().replace(/^us:/,'');
      return this.result.items.filter(r=>(!q || (r.code+' '+r.name).toLowerCase().includes(q)) &&
        (!this.sector || (r.sector||'未分类')===this.sector) && (!this.board || r.board===this.board))
        .sort((a,b)=>{const x=a[this.sort],y=b[this.sort];
          if(x==null||y==null)return x==null?(y==null?a.code.localeCompare(b.code):1):-1;
          return this.dir*(typeof x==='string'?x.localeCompare(y):x-y)||a.code.localeCompare(b.code);
        });
    },
  },
  methods: {
    ...hongKongMarket.methods,
    openStock(code) { this.$emit('stock', code); },
    lineChart(chart, compact=false) {
      const start=chart?.sessionStart||'09:30', end=chart?.sessionEnd||'16:00';
      const minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
      const times=Array.from({length:Math.max(0,minutes(end)-minutes(start))+1},(_,i)=>{
        const n=minutes(start)+i;return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
      });
      const points=new Map((chart?.points||[]).filter(p=>p.time>=start&&p.time<=end&&Number.isFinite(p.price)).map(p=>[p.time,p.price]));
      const values=times.map(t=>points.get(t)??null);
      const valid=values.filter(Number.isFinite), previous=chart?.previous, hasPrevious=Number.isFinite(previous)&&previous>0;
      const last=valid.at(-1), color=last==null||!hasPrevious?gray:last>=previous?red:green;
      // A reference markLine alone does not expand ECharts' value-axis bounds.
      // Explicit symmetric bounds keep yesterday's close at the centre, even on gap-up days.
      const extent=hasPrevious?Math.max(previous*.001,...valid.map(v=>Math.abs(v-previous)))*1.08:null;
      const min=hasPrevious?previous-extent:undefined, max=hasPrevious?previous+extent:undefined;
      const gapLines=[];
      let prior=-1;
      values.forEach((v,i)=>{
        if(v==null)return;
        if(prior>=0&&i-prior>1&&i-prior<=6)gapLines.push([
          {coord:[times[prior],values[prior]]},{coord:[times[i],v]},
        ]);
        prior=i;
      });
      const priceAxis={...axis,type:'value',scale:true,show:!compact,min,max,interval:extent?extent/2:undefined,
        axisLabel:{...axis.axisLabel,formatter:v=>Number(v).toFixed(3),color:v=>hasPrevious?(v>previous+1e-8?red:v<previous-1e-8?green:gray):gray}};
      const reference=hasPrevious&&!compact?[{yAxis:previous,lineStyle:{color:gray,type:'dashed',width:1.5},
        label:{show:true,position:'insideMiddleTop',formatter:'昨收 '+previous.toFixed(3)+' · 0.00%',color:gray}}]:[];
      return {animation:false,tooltip:{...tooltip,trigger:'axis',valueFormatter:v=>v==null?'暂无该分钟报价':Number(v).toFixed(3)+(hasPrevious?'（'+pct((v/previous-1)*100)+'）':'')},
        grid:compact?{left:1,right:1,top:4,bottom:4}:{left:72,right:78,top:28,bottom:35},
        xAxis:{...axis,type:'category',data:times,boundaryGap:false,show:!compact,
          axisLabel:{...axis.axisLabel,interval:(i,t)=>t===start||t===end||t.endsWith(':00'),showMinLabel:true,showMaxLabel:true}},
        yAxis:[priceAxis,...(hasPrevious?[{...priceAxis,position:'right',splitLine:{show:false},
          axisLabel:{...priceAxis.axisLabel,formatter:v=>Math.abs(v-previous)<1e-8?'0.00%':pct((v/previous-1)*100)}}]:[])],
        series:[{type:'line',data:values,connectNulls:false,smooth:false,showSymbol:false,
          lineStyle:{width:compact?1.5:2,color},itemStyle:{color},
          markLine:{silent:true,symbol:'none',label:{show:false},lineStyle:{color,type:'dashed',width:compact?1:1.5},data:[...reference,...gapLines]}}]};
    },
    autoRefresh() {
      if (!this.auto || document.hidden || this.detailBusy || this.busy) return;
      return this.refresh(true);
    },
    async loadDetail(code, force=false) {
      const sequence=++this.detailSequence;
      if(!code||this.detailData?.quote?.code!==code)this.detailData=null;
      this.detailError='';this.detailBusy=!!code;
      if(!code)return;
      try {
        const result=await api('usmarket/detail?code='+encodeURIComponent(code)+(force?'&refresh=1':''));
        if(result.error)throw Error(result.error);
        if(sequence===this.detailSequence)this.detailData=Vue.markRaw(result);
      } catch(e) {if(sequence===this.detailSequence)this.detailError=e.message||'美股详情读取失败';}
      finally {if(sequence===this.detailSequence)this.detailBusy=false;}
    },
    async refresh(force=false) {
      if(this.initialCode)return this.loadDetail(this.initialCode,force);
      if(this.busy)return;
      this.busy=true;
      try {
        this.result=Vue.markRaw(await fetchUSMarket(force));
        this.$emit('quotes',this.result.items);this.page=Math.min(this.page,this.pages);this.error='';
      } catch {this.error='美股行情读取失败，请重试。';}
      finally {this.busy=false;}
    },
  },
  template: `
    <div class="hk-market">
      <div v-if="initialCode" class="stock-page hk-detail">
        <div class="line stock-nav">
          <a href="#/usmarket" @click.prevent="$emit('back')"><i-c n="ChevronLeft"></i-c>返回美股市场</a><span>/</span>{{detailQuote.instrumentType==='index'?'指数详情':'个股详情'}}
        </div>
        <p v-if="detailError" class="warning" role="alert">{{detailError}}</p>
        <section class="profile" :aria-busy="detailBusy">
          <div class="line flex">
            <h1>{{detailQuote.name||initialCode}}</h1>
            <div class="listing-meta"><small>{{initialCode}}{{detailQuote.sector?' · '+detailQuote.sector:''}}</small><span>{{detailQuote.instrumentType==='index'?'美股指数':'美股'}}</span><span>{{detailQuote.board}}</span><span>{{detailQuote.session||'交易状态未知'}}</span><span>{{detailQuote.instrumentType==='index'?'点位':'USD'}} · 美东时间</span></div>
            <div class="push"></div>
            <label class="auto"><input type="checkbox" :checked="auto" @change="$emit('update:auto',$event.target.checked)" /><span></span>自动刷新</label>
            <button class="box" @click="loadDetail(initialCode,true)" :disabled="detailBusy"><i-c n="RefreshCw" :class="{spin:detailBusy}" :s="15"></i-c>{{detailBusy?'加载中…':'刷新行情'}}</button>
          </div>
          <p v-if="detailBusy&&!detailData" class="sample-scope" role="status">正在获取美股报价及图表…</p>
          <template v-if="detailData">
            <div class="overview-line">
              <div class="line flex" :class="tone(detailQuote.pct)"><strong>{{value(detailQuote,'price')}}</strong>{{pct(detailQuote.pct)}}<small>{{detailQuote.asof||'暂无报价时间'}}</small></div>
              <div class="quote-fields"><span v-for="[key,label] in detailFields" :key="key">{{label}}<b>{{value(detailQuote,key)}}</b></span></div>
            </div>
            <div class="tags hk-quote-meta"><small>{{detailQuote.instrumentType==='index'?'单位 点位':'币种 '+(detailQuote.currency||'—')}}</small><small>昨收 {{value(detailQuote,'previous')}}</small><small role="status">{{auto?'自动刷新 · 每60秒':'自动刷新已关闭'}}</small><small v-if="detailQuote.instrumentType!=='index'">成交量 {{value(detailQuote,'volume')}} 股</small><small v-if="detailQuote.instrumentType!=='index'">总市值 {{value(detailQuote,'totalCap')}}</small></div>
          </template>
        </section>
        <div class="warning" v-if="detailData&&(detailData.quoteStale||detailQuote.missing)">{{detailQuote.missing?'当前暂无有效报价。':'报价更新失败，显示缓存行情，请留意行情时间。'}}</div>
        <div v-if="detailData" class="charts-row single">
          <section class="price-chart">
            <div class="chart-tabs" role="group" aria-label="美股详情图表周期">
              <small v-if="chartMode==='minute'">常规交易时段 {{detailData.minute.sessionStart||'09:30'}}–{{detailData.minute.sessionEnd||'16:00'}} ET</small><button :aria-pressed="chartMode==='minute'" @click="chartMode='minute'">分时</button><button :aria-pressed="chartMode==='daily'" @click="chartMode='daily'">日K</button>
              <span v-if="chartMode==='daily'" class="hk-adjust-note">源站 OHLC</span>
              <div v-if="chartMode==='daily'" class="segments k-periods" role="group" aria-label="美股日K显示范围"><button v-for="n in [5,10,15,30,60,120,250]" :key="n" :class="{on:activePeriod===n}" :aria-pressed="activePeriod===n" @click="activePeriod=n">{{n}}日</button></div>
              <button v-if="chartMode==='minute'" title="刷新分时" :disabled="detailBusy" @click="loadDetail(initialCode,true)"><i-c n="RefreshCw" :class="{spin:detailBusy}" :s="15"></i-c>刷新分时</button>
            </div>
            <p v-if="chartMode==='minute'" class="sample-scope">昨收为中轴 · 左侧价格 / 右侧涨跌幅；虚线连接两端真实报价间不超过 5 分钟的缺口，不代表缺失分钟的成交价格；较长缺口及未交易时间留空。</p>
            <div class="plot">
              <div v-if="chartMode==='minute'&&detailPoint" class="minute-key hk-minute-key"><span :class="tone(detailQuote.pct)">分时价 {{detailPoint.price.toFixed(3)}}</span><span>昨收 {{value({previous:detailData.minute.previous},'previous')}}</span><small>{{detailData.minute.date}} {{detailPoint.time}}</small></div>
              <div v-else-if="chartMode==='daily'&&detailBar" class="ma-key"><span>{{detailBar.date}}</span><span v-for="[key,label] in [['open','开'],['high','高'],['low','低'],['close','收']]">{{label}} {{value(detailBar,key)}}</span><small>· 源站 OHLC</small></div>
              <p class="warning" v-if="(chartMode==='minute'?detailData.minute:detailData.daily)?.stale">{{(chartMode==='minute'?detailData.minute:detailData.daily)?.message}} {{(chartMode==='minute'?detailData.minute:detailData.daily)?.error||''}}</p>
              <chart v-if="detailHasChart" class="hk-detail-chart" :option="detailChart"></chart><p v-else class="hk-chart-empty">暂无可用图表数据，请稍后刷新。</p>
            </div>
          </section>
        </div>
        <footer v-if="detailData"><a v-if="detailData.minute.sourceUrl" :href="detailData.minute.sourceUrl" target="_blank" rel="noopener">查看分时原始数据（1分钟）</a><br>{{detailData.source}} · {{detailData.message}}<br>分时与报价可能不同步，请以各自时间为准；{{detailQuote.instrumentType==='index'?'指数按点位展示':'美元计价'}}；仅常规交易时段价格，不展示盘前盘后价格。仅供本地研究。</footer>
      </div>
      <template v-else>
      <div class="warning" v-if="error||result.stale||result.directoryStale">{{error|| (result.stale?result.message:'股票名录更新失败，暂用已缓存名录。')}} {{result.stale?result.error||'':''}}</div>
      <div class="indices hk-indices">
        <a class="idx" v-for="r in result.indices" :key="r.code" :href="'#/usmarket/index/'+r.code.slice(1)" @click.prevent="$emit('stock',r.code)" :aria-label="'查看指数详情 '+r.name">
          <div><div class="idxname">{{r.name}} <small>{{r.code}}</small></div>
            <strong :class="tone(r.pct)">{{value(r,'price')}}</strong>
            <div class="quote" :class="tone(r.pct)"><i-c :n="r.pct>=0?'ArrowUpRight':'ArrowDownRight'" :s="16"></i-c>{{signed(r.change)}}<b>{{pct(r.pct)}}</b></div>
            <small class="hk-index-time">{{r.asof}}</small>
          </div>
          <div class="hk-index-chart"><chart v-if="r.minute?.points?.length" class="spark" :option="lineChart(r.minute,true)"></chart><small v-else class="spark-wait">分时暂不可用</small><small class="hk-chart-date">{{r.minute?.date||''}} · 1分钟{{r.minute?.stale?' · 缓存':''}}</small></div>
        </a>
        <section class="idx hk-coverage"><div><div class="idxname">美股市场 <small>股票数量</small></div>
          <strong>{{result.total??'—'}}</strong><div class="quote">可用报价 {{result.quoted??'—'}} · 无报价 {{result.items.filter(r=>r.missing).length}}</div>
          <small class="hk-index-time">{{busy?'同步中…':'最近获取 '+(result.at||'—')}}</small>
        </div></section>
      </div>
      <div class="visuals" v-if="traded.length">
        <section class="heat">
          <div class="cap line"><h2><button class="heatmap-entry" @click="$emit('view','cloud/us/all')" title="查看全部美股行业板块" aria-label="美股热力图，查看全部">美股热力图<span class="heatmap-entry-hint">查看全部<i-c n="ChevronRight" :s="14"></i-c></span></button></h2><small>行业板块 {{heatRows.length}} 个 · 面积按市值</small><div class="push"></div><div class="segments" role="group" aria-label="美股热力图显示指标">
            <button v-for="m in ['涨跌幅','市值']" :key="m" :class="{on:metric===m}" :aria-pressed="metric===m" @click="metric=m">{{m}}</button>
          </div></div>
          <chart class="map" :option="heatmap" @choose="pickHeat"></chart>
          <div class="heat-color-guide"><span title="方块面积按有市值及涨跌幅的股票总市值决定，颜色表示有效涨跌幅的等权平均值；切换按钮仅改变方块内显示的数值。">等权涨跌幅</span><div class="heat-color-scale">
            <div class="heat-color-swatches"><i v-for="v in [-5,-3,-2,-1,-0.5,-0.1,0,0.1,0.5,1,2,3,5]" :style="{background:heatColor(v)}"></i></div>
            <div class="heat-color-ticks"><span>≤−5%</span><span>−2%</span><span>0</span><span>+2%</span><span>≥+5%</span></div>
          </div><span>深色更强</span></div>
        </section>
        <section>
          <div class="cap line"><h2 class="distribution-heading">涨跌分布<span class="median-change" :class="tone(medianChange)">（涨跌中位数：{{pct(medianChange)}}）</span></h2><div class="push"></div><small class="market-sample-count">美股 {{result.total}} 只股票</small></div>
          <div class="sample-scope">参与统计 {{traded.length}} 个 · 无有效涨跌幅 {{result.items.length-traded.length}} 个（不计涨跌）</div>
          <div class="breadth"><b class="up">上涨 {{tradedBreadth[0]}}</b><span>平盘 {{tradedBreadth[1]}}</span><b class="down">下跌 {{tradedBreadth[2]}}</b></div>
          <div class="track"><span v-for="n in tradedBreadth" :style="{flex:n}"></span></div>
          <chart class="hist" :option="histogram"></chart>
          <div class="market-flow">
            <div><span>股票条目市值合计</span><strong>{{money(marketCap)}}美元</strong></div>
            <div><span>交易所</span><strong>Nasdaq / NYSE</strong></div>
            <div><span>统计口径</span><strong>有效涨跌幅股票</strong></div>
          </div>
        </section>
      </div>
      <section ref="list">
        <div class="cap line flex tablebar"><h2>个股行情</h2><small>{{rows.length}} 只股票</small><small class="list-scope">美股 · 美元计价 · 公开延迟行情</small><div class="push"></div>
          <select class="sector-select" v-model="sector" aria-label="美股行业"><option value="">全部行业</option><option v-for="s in sectors" :key="s">{{s}}</option></select>
          <select class="board-select" v-model="board" aria-label="美股交易所"><option value="">全部交易所</option><option>Nasdaq</option><option>NYSE</option></select>
          <label class="search"><i-c n="Search"></i-c><input type="search" v-model="query" placeholder="名称 / 美股代码（如 AAPL）" aria-label="搜索美股"></label>
          <button class="box" @click="refresh(true)" :disabled="busy" title="刷新美股"><i-c n="RefreshCw" :class="{spin:busy}"></i-c></button>
        </div>
        <div class="scroll"><table><thead><tr>
          <th class="left"><button @click="rank('code')">股票名称<i-c :s="13" n="ArrowUpDown"></i-c></button></th><th>行业 / 板块 / 币种</th>
          <th v-for="[key,label] in [['price','最新价'],['pct','涨跌幅'],['change','涨跌额'],['volume','成交量（股）'],['totalCap','总市值（美元）']]" ><button @click="rank(key)">{{label}}<i-c :s="13" :n="sort===key?(dir<0?'ArrowDown':'ArrowUp'):'ArrowUpDown'" :class="{selected:sort===key}"></i-c></button></th>
          <th>行情状态</th>
        </tr></thead><tbody><tr v-for="r in visible" :key="r.code">
          <td class="left"><a :href="'#/usmarket/'+r.code" :aria-label="'查看美股详情 '+r.name" @click.prevent="$emit('stock',r.code)"><b :class="tone(r.pct)">{{r.name}}</b><small>{{r.code}}</small></a></td>
          <td>{{r.sector||'未分类'}} / {{r.board}} / {{r.currency||'—'}}</td>
          <td v-for="key in ['price','pct','change','volume','totalCap']" :class="['pct','change'].includes(key)?tone(r[key]):''">{{value(r,key)}}</td>
          <td>{{r.missing?'暂无有效报价':'公开行情 · 抓取时间见页脚'}}</td>
        </tr></tbody></table></div>
        <p v-if="!rows.length">{{busy?'正在同步美股数据…':'暂无匹配的美股数据'}}</p>
        <div class="pager line"><small>共 {{rows.length}} 只股票 · 每页 50 个</small><div class="push"></div>
          <button title="上一页" :disabled="page<=1" @click="page--"><i-c n="ChevronLeft"></i-c></button>{{page}} / {{pages}}<button title="下一页" :disabled="page>=pages" @click="page++"><i-c n="ChevronRight"></i-c></button>
        </div>
      </section>
      <footer>{{result.source||'Nasdaq 官方目录和筛选行情 · Yahoo Finance 图表'}} · 最近抓取 {{result.at||'—'}} · {{result.message||'首次加载正在同步，请稍候。'}}<br>
        仅 Nasdaq / NYSE 股票与 ADR（含中概股），不含 ETF、OTC、优先股、权证、单位和债券；公开目录不能保证实时完整。行业分类沿用有效的 Nasdaq 缓存，备用源不提供行业时保留“未分类”。<br>
        美元计价；市值按股票条目相加，未做发行人去重，不代表全美股总市值。热力图面积按市值、颜色按有效涨跌幅等权平均（非官方行业指数）。不展示成交额、换手率；腾讯备用源报价时间为美东 ET，Nasdaq 列表时间为抓取时间。个股分时及源站日K（拆股处理以源站为准）时间为美东 EST/EDT；不提供暗盘、资金流和 GS 指标。仅供研究。</footer>
      </template>
    </div>`,
};
