// Local filters stay on-device. Model calls require an explicit action.
const researchDesk = {
  props: ['watchlist', 'auto'], emits: ['stock', 'toggle', 'view'],
  data() {
    const profile = { boards: ['主板','创业板','科创板','北交所'], risk:'均衡', mode:'全部', sector:'', min:'', max:'', period:5, only:false, count:15 };
    let tracked = [],positions=[];
    try {
      const stored=JSON.parse(localStorage.getItem('radar.ai.positions')||'[]'); if(Array.isArray(stored))positions=stored;
      Object.assign(profile, JSON.parse(localStorage.getItem('radar.ai.profile')));
      tracked = JSON.parse(localStorage.getItem('radar.ai.track') || '[]');
    } catch {}
    return { aiBusy:false, aiResult:null, aiArchive:[], access:'', profile, tracked,positions,draft:{},similar:null,symbol:'',pattern:'资金潜伏',eventSearch:'',horizon:7,theme:'',briefs:[], tabs:['今日策略','机会板块','智能选股','全球联动','事件驱动','持续跟踪','历史战绩','投研问答','AI设置','资金行为','机会日历','个股研究','我的持仓','投研简报'],
      tab:0, data:null, busy:false, error:'', query:'', sector:'', question:'', asked:'', stats:null, record:null, mode:'全部',
      strategies:['全部','低位潜伏','趋势启动','强势回调','事件驱动'],
      examples:['最近5天资金流入但涨幅小','美股半导体对A股影响','自选中资金背离','比较贵州茅台和中际旭创','排除创业板和科创板，流通市值50亿到300亿'] };
  },
  computed: {
    holdings(){
      const byCode=new Map(this.data.rows.map(s=>[s.code,s]));
      return this.positions.map(p=>{const s=byCode.get(p.code);return {...p,s,value:s?s.price*p.qty:null,gain:s?(s.price-p.cost)*p.qty:null};});
    },
    allocation(){
      const sectors={}, priced=this.holdings.filter(p=>p.s), total=priced.reduce((v,p)=>v+p.value,0);
      for(const p of priced)sectors[p.s.sector]=(sectors[p.s.sector]||0)+p.value;
      return {total,profit:priced.reduce((v,p)=>v+p.gain,0),missing:this.holdings.length-priced.length,
        groups:Object.entries(sectors).map(([name,value])=>({name,pct:value/total*100})).sort((a,b)=>b.pct-a.pct)};
    },
    alerts(){
      if(this.data.stale)return [];
      const codes=new Set([...this.watchlist,...this.positions.map(p=>p.code),...this.tracked.map(p=>p.code)]);
      const items=[];
      for(const s of this.data.rows){
        if(!codes.has(s.code))continue;
        const t=this.tracked.find(t=>t.code===s.code);
        const messages=[...s.risks,...s.patterns.filter(x=>['价涨资减','资金潜伏','突破前20日收盘高点'].includes(x))];
        if(t&&Math.abs(s.score-t.score)>=10)messages.push('较跟踪起点'+(s.score>t.score?'上升':'下降')+' ≥10 分');
        if(this.data.calendar.some(e=>e.code===s.code))messages.push('未来 30 天有事件');
        if(messages.length)items.push({code:s.code,name:s.name,text:messages.join(' · ')});
      }
      return items;
    },
    calendarItems(){return this.data.calendar.filter(e=>(e.title+(e.code||'')).includes(this.eventSearch)&&Date.parse(e.date)-Date.parse(this.data.generated.slice(0,10))<this.horizon*86400000);},
    focus(){return this.data.rows.find(s=>s.code===this.symbol||s.name===this.symbol);},
    themes(){return this.focus?Object.entries(this.data.concepts).filter(([name,codes])=>codes.includes(this.focus.code)).map(([name])=>name):[];},
    related(){return this.theme?this.data.rows.filter(s=>this.data.concepts[this.theme]?.includes(s.code)).slice(0,20):[];},
    filteredFlows(){return this.data.rows.filter(s=>s.dark!=null&&(!this.pattern||s.patterns.includes(this.pattern))).sort((a,b)=>(b.dark5??-Infinity)-(a.dark5??-Infinity)).slice(0,40);},
    picks() {
      const p=this.profile;
      if (this.data.stale) return [];
      return this.data.rows.filter(s=>s.eligible && p.boards.includes(s.board) && (!p.only || this.watchlist.includes(s.code)) &&
        (!p.min || s.cap!=null && s.cap>=Number(p.min)) && (!p.max || s.cap!=null && s.cap<=Number(p.max)) &&
        (!p.sector || s.sector===p.sector) && (p.mode==='全部'||s.modes.includes(p.mode)) &&
        (p.risk!=='稳健'||s.risk==='低' && s.score>=65) && (p.risk!=='均衡'||s.score>=60))
        .sort((a,b)=>b.score-a.score || b.returns[p.period]-a.returns[p.period]).slice(0,p.count);
    },
    leaders() {
      if(this.data.stale||this.data.state==='恐慌') return [];
      return this.data.sectors.filter(s=>s.count>=3 && s.stage!=='退潮' && s.name!=='未分类' && s.relative>0 && s.score>=55).slice(0,3);
    },
    answer() {
      const q=this.asked, db=this.data;
      if(!q) return {text:'请选择一个示例，或输入股票名称、代码和筛选条件。',rows:[]};
      const direct=db.rows.filter(s=>q.includes(s.code)||q.includes(s.name));
      const sector=!direct.length&&db.sectors.find(s=>q.includes(s.name));
      const range=q.match(/(\d+(?:\.\d+)?)亿?\s*(?:到|至|[-~])\s*(\d+(?:\.\d+)?)亿/);
      const exclude=q.match(/(?:排除|不要|剔除)([^，。；,]+)/)?.[1]||'';
      const flow=/资金流入|暗盘流入/.test(q), divergence=q.includes('背离');
      const watch=q.includes('自选'), overseas=/美股|港股/.test(q);
      const period=Number(q.match(/(\d+)\s*(?:个交易日|天|日)/)?.[1]||5);
      if(flow && ![1,3,5].includes(period)) return {text:'资金查询支持当日或连续 3、5 个交易日，其他周期不以短窗口代替。',rows:[]};
      const mode=this.strategies.slice(1).find(m=>q.includes(m));
      if(!direct.length&&!sector&&!range&&!exclude&&!flow&&!divergence&&!watch&&!mode&&!overseas&&!/策略|市场|推荐|机会/.test(q))
        return {text:'没有识别出股票或筛选条件。可参考上面的提问示例。',rows:[]};
      const peers=db.markets.filter(m=>q.includes(m.name)).flatMap(m=>m.peers.filter(p=>p.valid && (!sector||sector.name===p.sector)).map(p=>m.name+' '+p.sector+' '+this.pct(p.move)));
      let rows=direct.length?direct:watch?db.rows:this.picks;
      if(!direct.length && !watch && (flow||range||exclude||mode||sector||divergence)) rows=db.rows.filter(s=>s.eligible&&!db.stale);
      rows=rows.filter(s=>(!sector||s.sector===sector.name)&&(!watch||this.watchlist.includes(s.code)) && !exclude.includes(s.board) &&
        (!range||s.cap!=null&&s.cap>=+range[1]&&s.cap<=+range[2]) && (!mode||s.modes.includes(mode)) &&
        (!flow || (period===1?s.dark:s['dark'+period])>0 && (!/涨幅小|横盘/.test(q)||s.returns[period]!=null&&Math.abs(s.returns[period])<=3)) &&
        (!divergence||s.dark!=null && s.dark*s.pct<0));
      const text=[overseas?(peers.slice(0,4).join('；')||'无有效海外同业样本')+'。同业涨跌不代表 A 股必然跟随。':'',
        sector?sector.name+' · '+sector.stage+'，近 5 日中位数 '+this.pct(sector.stats[2].change)+'。':'',
        flow?period+' 日暗盘合计为正'+(/涨幅小|横盘/.test(q)?'，同期涨跌不超过 ±3%':'')+'。':'',divergence?'当日暗盘和价格方向相反。':'',
        direct.length||watch?'查询结果包含未入选股票。':'仅显示通过风险筛选的样本。',
        '匹配 '+rows.length+' 只，按研究分展示前 15 只。'].join('');
      return {text,rows:rows.slice(0,15)};
    },
    shown() {
      if(this.tab===7) return this.answer.rows;
      if(this.tab===5) return this.data.rows.filter(s=>this.tracked.some(t=>t.code===s.code));
      if(this.tab===2 && (this.query||this.sector)) return this.data.rows.filter(s=>(!this.sector||s.sector===this.sector) && (s.code+s.name).includes(this.query)).slice(0,30);
      return this.tab===0?this.picks.slice(0,5):this.picks;
    },
    guidance() {
      if(this.data.stale) return '行情已过期或交易日未核实，仅供查看，不生成当前名单。';
      if(this.data.state==='恐慌') return '上涨家数不足 16%，暂停筛选，等待市场广度修复。';
      if(!this.data.rows.some(s=>s.established)) return '缺少上市时间证据，请先准备历史库。未核实满 60 个交易日的股票暂不入选。';
      if(!this.picks.length) return '暂无符合当前偏好和风险条件的标的，无需强行入选。';
      return (this.data.state==='弱势'?'弱势期仅保留 68 分及以上样本。':'') + '优先核对 '+[...new Set(this.picks.slice(0,5).map(s=>s.sector))].join('、')+' 的资金持续性和事件兑现风险。';
    },
  },
  watch: {
    profile:{deep:true,handler(p){this.persist('profile',p);}},
    tracked:{deep:true,handler(t){this.persist('track',t);}},
    positions:{deep:true,handler(p){this.persist('positions',p);}},
    tab(n){if(n===13)this.getBriefs();if(n===6){this.history();this.getBriefs();}},
  },
  mounted(){
    this.route(); window.addEventListener('hashchange',this.route); window.addEventListener('popstate',this.route);
    this.load(); this.timer=setInterval(()=>{if(!document.hidden && (this.data?.job.running||this.auto&&Date.now()-this.updated>60000))this.load();},5000);
  },
  beforeUnmount(){clearInterval(this.timer); window.removeEventListener('hashchange',this.route);window.removeEventListener('popstate',this.route);},
  methods:{
    async consult(kind,stock){
      if(this.aiBusy)return;
      if(!window.isSecureContext){this.error='请使用 HTTPS 或本机地址';return;}
      const body={kind,codes:[]};let label='';
      if(kind==='stock'){body.codes=[stock.code];label=stock.name+' · 个股深研';}
      if(kind==='ask'){
        body.question=this.question.trim();if(!body.question){this.error='请输入研究问题';return;}
        this.asked=body.question;label=body.question;
        if(body.question.includes('自选')){
          if(!confirm('本次将向服务器和模型发送前 15 只自选股代码及问题，是否继续？'))return;
          body.codes=this.watchlist.slice(0,15);
          if(!body.codes.length){this.error='暂无自选股';return;}
        }
      }
      if(kind==='portfolio'){
        if(!this.holdings.length||this.holdings.length>20||this.allocation.missing||!this.allocation.total){this.error='需要 1–20 只均有报价的持仓';return;}
        if(!confirm('本次向服务器和企业模型发送持仓代码及市值占比，不发送成本、数量、日期或笔记。是否同意？'))return;
        body.consent=true;body.codes=this.holdings.map(p=>p.code);body.weights=this.holdings.map(p=>+(100*p.value/this.allocation.total).toFixed(5));label='持仓风险诊断';
      }
      if(!this.access){this.error='请先输入研究访问码（不是模型密钥）';this.$el.querySelector('[aria-label=研究访问码]')?.focus();return;}
      this.$el.querySelector('[aria-label=研究访问码]')?.scrollIntoView({block:'center'});this.aiBusy=true;this.aiResult=null;this.error='';
      try{
        const res=await fetch('/api/intelligence',{method:'POST',headers:{'Content-Type':'application/json','X-Radar-Access':this.access},body:JSON.stringify(body)});
        const result=await res.json();if(!res.ok)throw Error(result.error||'分析失败');
        this.aiResult={...result,label};
      }catch(e){this.error=e.message;}finally{this.aiBusy=false;}
    },
    savePosition(){
      const {code,qty,cost,note,bought}=this.draft;
      if(!this.data.rows.some(s=>s.code===code)||!Number.isSafeInteger(qty)||qty<=0||!Number.isFinite(cost)||cost<=0||!Number.isFinite(qty*cost)||bought>this.data.generated.slice(0,10)){
        this.error='请核对六位股票代码、正整数股数、正成本和买入日期';return;
      }
      this.positions=[...this.positions.filter(p=>p.code!==code),{code,qty,cost,note,bought}];
      this.draft={};this.error='';
    },
    async compare(code){
      this.symbol=code;this.theme='';this.tab=11;this.similar=null;
      if(!this.focus){this.error='请输入完整股票名称或代码';return;}
      const target=this.focus.code;this.error='';
      try{const result=await api('intelligence?similar='+target);if(this.focus?.code===target)this.similar={...result,code:target};}catch(e){this.error=e.message;}
    },
    async getBriefs(){try{this.aiArchive=await api('intelligence?analysis=1');this.briefs=await api('intelligence?briefs=1');}catch(e){this.error=e.message;}},
    async enableNotify(){
      if(!window.Notification){this.error='当前浏览器不支持桌面通知';return;}
      this.profile.notify=(await Notification.requestPermission())==='granted';
      if(!this.profile.notify)this.error='未获得通知权限';else this.notify();
    },
    notify(){
      if(!this.profile.notify||!window.Notification||Notification.permission!=='granted')return;
      const hour=Number(this.data.generated.slice(11,13));if(hour<9||hour>=16)return;
      try{
        const day=this.data.generated.slice(0,10),key='radar.ai.notices';
        const sent=JSON.parse(localStorage.getItem(key)||'{}');
        const ids=sent.day===day?sent.ids:[];
        const fresh=this.alerts.filter(a=>!ids.includes(a.code+a.text));
        if(!fresh.length||Date.now()-(sent.at||0)<1800000)return;
        new Notification('投研提醒 · '+fresh.length+' 只关注股有变化',{body:'打开投研中心 → 我的持仓，核对信号与事件。'});
        localStorage.setItem(key,JSON.stringify({day,ids:ids.concat(fresh.map(a=>a.code+a.text)),at:Date.now()}));
      }catch{this.profile.notify=false;this.error='桌面通知不可用，已保留站内提醒';}
    },
    route(){const code=location.hash.match(/^#\/intelligence\/(\d{6})$/)?.[1];if(code){this.tab=2;this.query=code;this.sector='';}},
    persist(k,v){try{localStorage.setItem('radar.ai.'+k,JSON.stringify(v));}catch{this.error='本机未允许保存偏好';}},
    pct(v){return v==null?'—':(v>0?'+':'')+v.toFixed(2)+'%';},
    cash(v){return v==null?'—':(v/1e8).toFixed(2)+'亿';},
    tone(v){return v>0?'ai-rise':v<0?'ai-fall':'';},
    async load(){
      if(this.busy)return;
      this.busy=true;this.error='';
      try{
        const d=await api('intelligence?since='+encodeURIComponent(this.data?.generated||''));
        if(!d.unchanged){d.rows=Vue.markRaw(d.rows); if(d.concepts)d.concepts=Vue.markRaw(d.concepts);}
        if([6,13].includes(this.tab)&&(d.latestAI?.[0]?.status!==this.aiArchive[0]?.status||d.latestAI?.[0]?.stamp!==this.aiArchive[0]?.stamp))this.getBriefs();
        this.data=d.unchanged?{...this.data,...d}:d;this.notify();
      }catch(e){this.error=e.message;if(this.data)this.data.stale=true;}
      finally{this.busy=false;this.updated=Date.now();}
    },
    async sync(){
      try{const end=new Date(Date.now()+8*3600000-86400000),start=new Date(+end-109*86400000);
        this.data.job=await api('lab',{action:'sync',include_bj:true,start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10)});
      }catch(e){this.error=e.message;}
    },
    async history(stamp){try{if(stamp)this.record=await api('intelligence?stamp='+encodeURIComponent(stamp));else this.stats=await api('intelligence?history=1');}catch(e){this.error=e.message;}},
    select(name){this.tab=2;this.sector=name;this.query='';},
    track(s){const old=this.tracked.find(t=>t.code===s.code);if(old)this.tracked.splice(this.tracked.indexOf(old),1);
      else if(this.tracked.length<20)this.tracked.push({code:s.code,name:s.name,asof:this.data.asof,price:s.price,score:s.score});else this.error='最多跟踪 20 只，请先移除一只。';},
  },
  template:`
  <main class="wrap ai-desk">
    <div class="ai-head"><h1>AI 投研中心</h1><span>{{data?.modelStatus?.enterprise?'量化 + 企业模型':'本地量化'}} · {{data?.version||'研究模式'}}</span><button class="box" @click="load" :disabled="busy">{{busy?'分析中…':'刷新报告'}}</button></div>
    <div class="ai-nav"><button v-for="(t,i) in tabs" :class="{chosen:tab===i}" @click="tab=i">{{t}}</button></div>
    <p v-if="error" class="ai-warn">{{error}}</p>
    <template v-if="data">
      <div class="ai-byline">行情 {{data.asof}}　生成 {{data.generated}} · 北京时间　研究分不是上涨概率，不自动交易</div>
      <p v-if="data.stale||data.warning" class="ai-warn">{{data.stale?'非当前行情 · 暂停推荐。':''}} {{data.warning}}</p>
      <section v-if="data.modelStatus?.interactive && [2,7,11,12].includes(tab)" class="ai-panel">
        <div class="ai-row"><strong>AI 研究</strong><input type="password" aria-label="研究访问码" autocomplete="off" placeholder="研究访问码（非 API Key）" v-model.trim="access"><button v-if="access" @click="access='';aiResult=null">清除</button></div>
        <small>访问码仅在本页内存中使用。手动分析共用每分钟 5 次、24 小时 100 次额度。模型回答需核实。</small>
        <p v-if="aiBusy" role="status">正在核对行情和研究证据…</p>
        <article v-if="aiResult" aria-live="polite"><h3>{{aiResult.label}}</h3><small>行情 {{aiResult.asof}} · 本次生成 {{aiResult.tokens||'—'}} tokens</small><p class="ai-prose">{{aiResult.text}}</p>
        <details><summary>输入事件与来源</summary><a v-for="(e,i) in aiResult.sources" :href="e.url" target="_blank" rel="noopener noreferrer">[{{i+1}}] {{e.time}} {{e.source}} · {{e.title}}</a></details></article>
      </section>
      <section class="ai-panel" v-if="(tab===0||tab===13||tab===6) && data.modelStatus?.enterprise">
        <div class="ai-head"><h2>{{tab===6?'AI 收盘复盘':'AI 联合研判'}}</h2><button @click="tab===13?getBriefs():tab=13">查看全部研判 →</button></div>
        <small>同一企业模型分角色分析 · 北京时间 · 归档仅代表当时判断，不是实时交易信号</small>
        <p v-if="!(tab===0?data.latestAI:aiArchive)?.some(r=>tab!==6||r.stamp.endsWith('15:30'))">暂无归档，等待有效行情和下一研究时段。</p>
        <details v-for="(r,i) in (tab===0?data.latestAI:aiArchive).filter(r=>tab!==6||r.stamp.endsWith('15:30'))" :key="r.stamp" :open="i===0">
          <summary>{{r.stamp}} · {{r.kind||'分角色分析'}} · {{r.status==='ready'?'已完成':r.status==='running'?'生成中':'未完成，请参考量化报告'}}</summary>
          <template v-if="r.status==='ready'"><small>行情 {{r.asof}} · 已记录 {{r.tokens||'—'}} tokens</small><h3>首席策略师</h3><p class="ai-prose">{{r.text}}</p>
          <details v-for="(v,k) in r.opinions"><summary>{{k}} {{v?'':'· 缺失'}}</summary><p class="ai-prose">{{v||'接口未返回有效意见'}}</p></details>
          <details><summary>本期事件原文</summary><a v-for="(e,j) in r.sources" :href="e.url" target="_blank" rel="noopener noreferrer">[{{j+1}}] {{e.time}} {{e.source}} · {{e.title}}</a></details></template>
        </details>
      </section>
      <div v-if="data.job.running || data.job.error || data.job.failed?.length || !data.stats[5].count" class="ai-hint">
        {{data.job.running?'历史库同步中 '+data.job.done+'/'+data.job.total:data.job.error|| (data.job.failed?.length?'部分交易日下载失败':'60 日数据未就绪')}}
        <button v-if="!data.job.running" @click="sync">补齐近 110 天日线</button> <button @click="$emit('view','archive')">历史库 →</button>
      </div>
      <section v-if="tab===9" class="ai-panel">
        <h2>资金行为与技术形态</h2><p>全市场观察，不等于入选。按 5 日累计暗盘降序，列出前 40 只。资金含本地估计，不推断交易者身份。</p>
        <div class="ai-row"><select v-model="pattern"><option value="">不限形态</option><option v-for="v in ['资金潜伏','流入提速','价跌资增','价涨资减','板块补涨观察','均线多头','放量上涨','缩量回调','突破前20日收盘高点','跌破前20日收盘低点','波动收缩']">{{v}}</option></select></div>
        <div class="ai-scroll"><table><thead><tr><th>股票</th><th>今日资金排名</th><th>连续流入</th><th>今日</th><th>3 日</th><th>5 日</th><th>当日占成交</th><th>占流通市值</th><th>形态</th></tr></thead><tbody><tr v-for="s in filteredFlows"><td><button @click="compare(s.code)">{{s.name}}</button></td><td>{{s.flowRank}}</td><td>{{s.flowDays??'—'}}</td><td v-for="v in [s.dark,s.dark3,s.dark5]" :class="tone(v)">{{cash(v)}}</td><td>{{pct(100*s.dark/s.amount)}}</td><td>{{pct(s.cap?s.dark/s.cap/1e6:null)}}</td><td>{{s.patterns.join(' · ')||'—'}}</td></tr></tbody></table></div><p v-if="!filteredFlows.length">无匹配资金样本</p>
      </section>
      <section v-if="tab===10" class="ai-panel">
        <h2>机会与风险日历 · {{calendarItems.length}} 条</h2><p>含今天，按自然日计算。解禁与披露安排可能变化，需复核原始公告。东方财富及授权补充源，非全量。</p>
        <div class="ai-row"><select v-model.number="horizon"><option v-for="n in [3,5,7,14,30]" :value="n">未来 {{n}} 天</option></select><input v-model.trim="eventSearch" placeholder="输入名称、代码或事件"></div>
        <p v-if="!calendarItems.length">当前区间暂无已核实时间的事件，不代表没有风险。</p>
        <p v-for="e in calendarItems.slice(0,200)">{{e.date}}　<button v-if="e.code" @click="compare(e.code)">{{e.code}}</button>　<a :href="e.url" target="_blank" rel="noopener noreferrer">{{e.title}} ↗</a></p><p v-if="calendarItems.length>200">仅展示前 200 条，请缩小范围。</p>
      </section>
      <section v-if="tab===11" class="ai-panel">
        <h2>个股研究 · 多视角交叉核对</h2>
        <form class="ai-row" @submit.prevent="compare(symbol)"><input placeholder="完整名称或六位代码" v-model.trim="symbol" @input="theme='' "><button class="ai-primary">查历史相似</button></form>
        <button class="ai-primary" v-if="focus&&data.modelStatus?.interactive" :disabled="aiBusy||data.stale" @click="consult('stock',focus)">AI 深度分析</button>
        <template v-if="focus"><h3>{{focus.name}} · {{focus.sector}} · {{focus.score}} 分</h3>
          <p>资金与技术：{{focus.patterns.join('、')||'没有明确形态'}}。5 日暗盘 {{cash(focus.dark5)}}，量比 {{focus.multiple??'—'}}。</p>
          <p>支持因素：{{Object.entries(focus.factors).filter(a=>a[1]>=60).map(a=>a.join(' ')).join(' · ')||'暂无强信号'}}。反方核查：{{focus.counter}} · {{focus.risks.join('、')||'注意事件兑现风险'}}。</p>
          <p v-if="focus.finance?.period">财报 {{focus.finance.period}} · 营收同比 {{pct(focus.finance.revenue)}} · 净利润同比 {{pct(focus.finance.profit)}} · ROE {{pct(focus.finance.roe)}}</p>
          <p v-if="focus.institution">东方财富 {{focus.institution.day}} · 动态 PE {{focus.institution.pe??'—'}} · 机构参与度 {{pct(focus.institution.org)}}（供应商估计，非机构持仓）</p>
          <p v-for="e in data.calendar.filter(e=>e.code===focus.code)">{{e.date}} · {{e.title}}</p>
          <h3>概念关联 · {{data.conceptDate||'无快照'}}</h3><p>概念标签仅供探索，不证明供应、客户关系或收入占比。</p>
          <div class="ai-row"><button v-for="n in themes" @click="theme=n" :class="{'ai-primary':theme===n}">{{n}}</button><span v-if="!themes.length">暂无关联</span></div>
          <div class="ai-row"><button v-for="s in related" @click="compare(s.code)">{{s.name}} {{pct(s.pct)}}</button></div>
          <h3>历史相似行情</h3><p>比较同股 1/3/5/7 日涨幅，按周期平方根缩放，均方根差 ≤2，最多 50 例。历史信号须已有随后 7 个交易日的日线。次日开盘模拟；窗口可重叠，盘中与收盘不可等同，不作概率预测。</p>
          <template v-if="similar?.code===focus.code"><p>{{similar.days}} 个历史交易日 · {{similar.cases.length}} 个相似窗口。{{similar.cases.length<30?'样本不足，谨慎解读。':''}}</p>
          <div class="ai-scroll"><table><thead><tr><th>周期</th><th>可结算</th><th>正收益占比</th><th>平均</th><th>中位</th><th>最差</th></tr></thead><tbody><tr v-for="x in similar.summary"><td>{{x.n}} 日</td><td>{{x.count}}</td><td v-for="k in ['win','avg','median','worst']">{{pct(x[k])}}</td></tr></tbody></table></div>
          <details><summary>查看案例</summary><p v-for="c in similar.cases">{{c.day}} · 差距 {{c.distance}} · {{c.status}} · 3 日 {{pct(c.returns[3])}} · 5 日 {{pct(c.returns[5])}} · 7 日 {{pct(c.returns[7])}}</p></details></template>
        </template>
      </section>
      <section v-if="tab===12" class="ai-panel">
        <button class="ai-primary" v-if="data.modelStatus?.interactive" :disabled="aiBusy||data.stale" @click="consult('portfolio')">AI 持仓诊断</button>
        <div class="ai-head"><h2>我的持仓 · 本机记录</h2><button v-if="!profile.notify" @click="enableNotify">开启桌面提醒</button><button v-else @click="profile.notify=false">关闭桌面提醒</button></div>
        <p>记录保存在此浏览器，不发送持仓给服务端。按代码保存或替换，成本自行调整；不含费用、分红和复权。提醒仅在投研页面运行、数据更新时生效。</p>
        <form class="ai-row" @submit.prevent="savePosition"><input placeholder="六位代码" v-model.trim="draft.code" required maxlength="6"><input placeholder="股数" type="number" min="1" required v-model.number="draft.qty"><input placeholder="成本价" type="number" min="0.0001" step="any" required v-model.number="draft.cost"><input type="date" aria-label="买入日" v-model="draft.bought"><input placeholder="研究笔记 / 失效条件" maxlength="300" v-model="draft.note"><button class="ai-primary">保存持仓</button></form>
        <template v-if="positions.length"><h3>已报价市值 {{allocation.total.toFixed(2)}} 元　浮盈亏 {{allocation.profit.toFixed(2)}} 元</h3><p>未计入 {{allocation.missing}} 只无报价标的。{{data.stale?'使用过期快照。':''}}</p>
          <div class="ai-row"><span v-for="g in allocation.groups" :class="{'ai-rise':g.pct>=40}">{{g.name}} {{pct(g.pct)}} {{g.pct>=40?'集中度偏高':''}}</span></div>
          <article v-for="p in holdings" class="ai-stock"><div class="ai-row"><button @click="compare(p.code)">{{p.s?.name||p.code}}</button><span>{{p.qty}} 股 · 成本 {{p.cost}} · 现价 {{p.s?.price??'—'}} · 浮盈亏 {{p.gain?.toFixed(2)??'—'}}</span><button @click="draft={...positions.find(x=>x.code===p.code)}">编辑</button><button @click="positions=positions.filter(x=>x.code!==p.code)">删除</button></div><p>{{p.bought}}　{{p.note}}</p></article>
        </template><h3>自选、持仓及跟踪提醒 · {{alerts.length}}</h3><p v-if="!alerts.length">暂无可用提醒</p><p v-for="a in alerts"><button @click="compare(a.code)">{{a.name}}</button> · {{a.text}}</p>
      </section>
      <section v-if="tab===13" class="ai-panel"><div class="ai-head"><h2>投研简报</h2><button @click="getBriefs">刷新归档</button></div>
        <p>北京时间 08:30、11:35、15:30 起各取首份符合条件的盘前、午间和盘后快照。只记录运行时的真实报告，正式战绩另见历史战绩。</p>
        <p v-if="!briefs.length">暂无归档，等待下一个有效时段。</p>
        <details v-for="(b,i) in briefs" :open="i===0"><summary>{{b.generated}} · {{b.kind}} · {{b.state}}</summary><p>行情 {{b.asof}} · 情绪 {{b.mood.value}} · {{b.sectors.join('、')||'暂无重点板块'}}</p><p v-for="s in b.picks"><button @click="compare(s.code)">{{s.name}}</button> {{s.score}} 分 · {{s.modes.join('、')}} · {{s.counter}}</p><p v-if="!b.picks.length">当时无通过风控的样本</p><p v-for="e in [...b.events,...b.calendar]"><a :href="e.url" target="_blank" rel="noopener noreferrer">{{e.time||e.date}} · {{e.title}}</a></p></details>
      </section>
      <section v-if="tab===8" class="ai-panel"><h2>数据源与覆盖</h2><p>快照样本数，不代表订阅完整性。事件、概念和机构参与度仅作参考。无报价时以空缺处理。</p><div class="ai-peer"><div v-for="q in data.quality"><b>{{q.name}} · {{q.count||'缺失'}}</b><p>{{q.at||'无时间戳'}}</p></div></div></section>
      <section v-if="tab===0" class="ai-panel ai-market">
        <div class="ai-head"><h2>{{data.state}}</h2><span>{{data.stats[0].count}} 只 · 成交 {{cash(data.amount)}} · 近涨停 {{data.up}} / 近跌停 {{data.down}} · 最高连续 {{data.streak}} 板</span></div>
        <div class="ai-row"><b>情绪 {{data.mood.value??'—'}} / 100 · {{data.mood.phase}}</b><span>突破前 20 日收盘高点 {{data.mood.high}} · 跌破低点 {{data.mood.low}}</span><button @click="tab=12">关注提醒 {{alerts.length}} →</button></div>
        <p>{{guidance}}</p>
        <div class="ai-grid"><div v-for="s in data.stats"><small>{{s.n}} 日中位涨幅</small><strong :class="tone(s.change)">{{pct(s.change)}}</strong><div class="ai-meter"><i :style="{width:(s.breadth||0)+'%'}"></i></div><small>上涨 {{s.breadth==null?'—':s.breadth+'%'}} · {{s.count}} 只</small></div></div>
        <p v-if="data.audit">模型风险复核 · {{data.audit}}</p>
      </section>
      <section class="ai-panel" v-if="tab===0 || tab===1">
        <div class="ai-head"><h2>机会板块</h2><button v-if="!tab" @click="tab=1">查看全部 →</button><span v-else>全行业 · 点击名称查看成分股</span></div>
        <div class="ai-scroll"><table><thead><tr><th>所属板块</th><th>阶段</th><th>研究分</th><th>覆盖</th><th>3 日</th><th>5 日</th><th>7 日</th><th>相对市场</th><th>今日上涨</th><th>暗盘净额 / 样本</th><th>流入前三集中度</th><th>7 日涨超 10%</th><th>上期阶段</th></tr></thead>
        <tbody><tr v-for="s in tab?data.sectors:leaders"><td><button @click="select(s.name)">{{s.name}} · {{s.count}}</button></td><td>{{s.stage}}</td><td>{{s.score}}</td><td>{{s.coverage}}%</td><td v-for="a in s.stats.slice(1,4)" :class="tone(a.change)">{{pct(a.change)}}</td><td>{{s.relative??'—'}} pp</td><td>{{s.stats[0].breadth}}%</td><td>{{cash(s.net)}} / {{s.flowCount}}</td><td>{{pct(s.concentration)}}</td><td>{{pct(s.crowd)}}</td><td>{{s.prior||'—'}}</td></tr></tbody></table></div>
        <p v-if="tab">对比基准：{{data.baseline||'等待首份正式归档'}} · 暗盘含估算，流入前三集中度仅按正流入样本计算。</p><p v-if="!tab&&!leaders.length">暂无兼具相对强度和板块广度的样本。</p>
      </section>
      <section class="ai-panel" v-if="tab===7">
        <h2>投研问答</h2><div class="ai-row"><button v-for="q in examples" @click="asked=question=q">{{q}}</button></div>
        <form class="ai-row" @submit.prevent="asked=question.trim()"><input v-model="question" placeholder="输入研究问题" maxlength="200"><button>本机筛选</button><button type="button" v-if="data.modelStatus?.interactive" class="ai-primary" :disabled="aiBusy||data.stale" @click="consult('ask')">问 AI</button></form><small>问 AI 会发送问题和相关行情，请勿输入私人信息。以下为本机筛选结果：</small><p>{{answer.text}}</p>
      </section>
      <section class="ai-panel" v-if="[0,2,5,7].includes(tab)">
        <div class="ai-head"><h2>{{['重点观察','','智能选股','','','持续跟踪','','匹配结果'][tab]}} · {{shown.length}}</h2><button v-if="tab===0" @click="select('')">智能选股 →</button><button v-if="tab===5" @click="$emit('view','monitor')">智能盯盘 →</button></div>
        <div v-if="tab===2" class="ai-row"><input v-model.trim="query" placeholder="查全部股票 · 名称或代码"><select v-model="sector"><option value="">不限板块</option><option v-for="s in data.sectors">{{s.name}}</option></select><button @click="select('')">个人名单</button><button @click="tab=8">调整偏好 →</button></div>
        <p v-if="tab===2">{{query||sector?'个股检索 · 含未通过风险筛选的股票，最多显示 30 只':profile.risk+' · '+profile.mode+' · 前 5 只重点，其余潜在 · 同分按 '+profile.period+' 日强度排序'}}</p>
        <p v-if="!shown.length">{{tab===5?'点击个股旁的「跟踪」保存观察起点，最多 20 只。':tab===2&&!sector&&!query?guidance:'暂无匹配样本'}}</p>
        <article v-for="s in shown" :key="s.code" class="ai-stock">
          <div class="ai-head"><button class="ai-name" @click="$emit('stock',s.code)">{{s.name}}</button><small>{{s.code}} · {{s.sector}}</small><b>{{s.score??'—'}} 分</b><small>覆盖 {{s.coverage}}%</small><button @click="$emit('toggle',s.code)">{{watchlist.includes(s.code)?'★ 已自选':'+ 加自选'}}</button><button @click="track(s)">{{tracked.some(t=>t.code===s.code)?'取消跟踪':'跟踪'}}</button></div>
          <div class="ai-row"><span v-for="m in s.modes" class="ai-tag">{{m}}</span><button @click="compare(s.code)">个股研究 →</button><button v-if="tab===2&&data.modelStatus?.interactive" :disabled="aiBusy||data.stale" @click="consult('stock',s)">AI 深度分析</button><span>{{s.risk}}风险</span><span v-for="n in [1,3,5,7]" :class="tone(s.returns[n])">{{n}}日 {{pct(s.returns[n])}}</span><span>流通 {{s.cap==null?'—':s.cap+'亿'}}</span></div>
          <p v-if="tab===5" v-for="t in tracked.filter(t=>t.code===s.code)">自 {{t.asof}} · {{t.price}} 元 / {{t.score}} 分 → {{s.price}} 元 · 未复权变化 {{pct(100*(s.price/t.price-1))}}</p>
          <p>{{s.risks.join(' · ')||s.counter}} · 当日暗盘 {{cash(s.dark)}} / 3 日 {{cash(s.dark3)}} / 5 日 {{cash(s.dark5)}}（当日来源：{{s.source||'缺失'}}）</p>
          <details><summary>评分依据与失效条件</summary><p><span v-for="(v,k) in s.factors">{{k}} {{v}}　</span></p><p>量比 {{s.multiple??'—'}} · GS {{s.gs??'—'}} · 活跃度 {{s.activity?.toFixed(2)??'—'}}（{{s.gsSource||'缺失'}}）</p><p>反证：{{s.counter}}。若板块退潮、出现负面事件或评分跌破筛选线，重新评估。</p>
          <p v-if="s.finance?.period">东方财富财报 · {{s.finance.period}}（{{s.finance.notice}} 披露） · 营收同比 {{pct(s.finance.revenue)}} · 净利润同比 {{pct(s.finance.profit)}} · 加权 ROE {{pct(s.finance.roe)}}</p>
          <p v-else-if="s.finance">基本面来源：{{s.finance.source}}</p>
          <a v-for="e in data.events.filter(e=>e.code?e.code===s.code:e.sectors.includes(s.sector)||e.title.includes(s.name)).slice(0,3)" :href="e.url" target="_blank" rel="noopener noreferrer">{{e.time}} · {{e.title}}</a></details>
        </article>
        <div v-if="tab===5" v-for="t in tracked.filter(t=>!shown.some(s=>s.code===t.code))">{{t.name}} · 暂无行情 <button @click="track(t)">取消跟踪</button></div>
      </section>
      <template v-if="tab===3"><section class="ai-panel" v-for="m in data.markets">
        <div class="ai-head"><h2>{{m.name}}</h2><span>{{m.at||'尚未获取'}} · {{m.source}}</span><button @click="$emit('view',m.name==='港股'?'hongkong':'usmarket')">进入市场 →</button></div>
        <p v-if="!m.usable">缓存不可用或已过期，不参与评分。</p>
        <div class="ai-row"><span v-for="i in m.indices">{{i.name}} <b :class="tone(i.pct)">{{pct(i.pct)}}</b> · {{i.asof}}</span></div>
        <p>海外同业中位涨跌幅 · 只作行业参照，不代表供应链关系</p>
        <div class="ai-peer"><button v-for="p in m.peers" @click="select(p.sector)">{{p.sector}} <b :class="tone(p.move)">{{pct(p.move)}}</b><small>{{p.codes}} {{p.valid?'':'· 未计分'}}</small></button></div>
      </section><section class="ai-panel"><h2>宏观与行业补充</h2><p>{{data.feed?data.feed.source+' · '+data.feed.asof:'暂无有效授权数据'}}</p><p v-for="(v,k) in data.feed?.macro">{{k}} · {{v}}</p></section></template>
      <section class="ai-panel" v-if="tab===4"><h2>近 72 小时事件 · {{data.events.length}}</h2><p>按标题去重，方向由关键词初筛，非事实认定。请核对原文、公告主体和是否已兑现。</p><p v-if="!data.events.length">没有可用的带时间戳新闻。</p>
        <article class="ai-stock" v-for="e in data.events"><a :href="e.url" target="_blank" rel="noopener noreferrer">{{e.title}} ↗</a><div class="ai-row"><small>{{e.time}}　{{e.tier}} · {{e.source}}</small><button v-if="e.code" @click="$emit('stock',e.code)">{{e.code}}</button><span>{{e.label}}</span><button v-for="name in e.sectors" @click="select(name)">{{name}}</button></div></article>
      </section>
      <section class="ai-panel" v-if="tab===6"><div class="ai-head"><h2>正式报告 · 前向跟踪</h2><button @click="history()">更新战绩</button></div>
        <p>每天 15:15 后首份满足数据要求的公共名单锁定，最多 15 只。与个人偏好、手动跟踪分开统计。未做样本外校准，暂无预测概率。</p>
        <template v-if="stats"><p v-if="!stats.logs.length">尚无正式报告。等待完整历史和有效收盘快照，不补写过去的推荐。</p>
        <template v-else><div class="ai-row"><select v-model="mode"><option v-for="m in strategies">{{m}}</option></select><select @change="$event.target.value&&history($event.target.value)"><option value="">查看原报告</option><option v-for="r in stats.logs" :value="r.stamp">{{r.stamp}} · {{r.state}} · {{r.count}} 只</option></select></div>
        <div v-if="record" class="ai-hint"><h3>{{record.generated}} · {{record.version}} · {{record.state}}</h3><p>行情 {{record.asof}} · {{record.sectors.map(s=>s.name).join(' / ')}}</p><p v-for="s in record.picks">{{s.name}} {{s.score}} 分 · {{s.modes.join(' / ')}} · {{s.counter}}</p><a v-for="e in record.events" :href="e.url" target="_blank" rel="noopener noreferrer">{{e.title}}</a></div>
        <details><summary>失败复盘 · 5 日负收益样本</summary><p v-for="t in stats.trades.filter(t=>t.returns[5]<0)">{{t.stamp}} · {{t.name}} · {{t.modes.join(' / ')}} · 5 日 {{pct(t.returns[5])}} · 对大盘 {{pct(t.excess[5])}} · {{t.excess[5]==null?'缺基准':t.excess[5]<0?'个股跑输，复核选股证据':'未跑输，复核市场环境'}}</p></details>
        <div class="ai-scroll"><table><thead><tr><th>周期</th><th>样本</th><th>平均表现</th><th>正收益占比</th><th>对沪深300差值</th></tr></thead><tbody><tr v-for="s in stats.stats.filter(s=>s.mode===mode)"><td>{{s.n}}日</td><td>{{s.count}}</td><td>{{pct(s.avg)}}</td><td>{{pct(s.win)}}</td><td>{{pct(s.excess)}}</td></tr></tbody></table></div>
        <p>下一交易日开盘为基准；首日仅浮动，3/5/7 日扣双边合计 0.15% 费用及滑点。沪深300 同期从入场日开盘计算，缺开盘价不估算。回撤按日收盘统计。</p>
        <div class="ai-scroll"><table><thead><tr><th>日期</th><th>股票</th><th>参考开盘价</th><th>1日</th><th>3日</th><th>5日</th><th>7日</th><th>最大回撤</th><th>状态</th></tr></thead><tbody><tr v-for="s in stats.trades.filter(s=>mode==='全部'||s.modes.includes(mode))"><td>{{s.stamp.slice(0,10)}}</td><td><button @click="$emit('stock',s.code)">{{s.name}}</button></td><td>{{s.price??'—'}}</td><td v-for="n in [1,3,5,7]">{{pct(s.returns[n])}}</td><td>{{pct(s.drawdown)}}</td><td>{{s.status}}</td></tr></tbody></table></div></template></template>
      </section>
      <section class="ai-panel" v-if="tab===8"><h2>我的研究偏好</h2><p>自动保存在当前浏览器，不改写公共报告。当前匹配 {{picks.length}} 只。</p>
        <div class="ai-row"><label v-for="b in ['主板','创业板','科创板','北交所']"><input type="checkbox" v-model="profile.boards" :value="b"> {{b}}</label><label><input type="checkbox" v-model="profile.only"> 仅自选</label></div>
        <div class="ai-settings"><label>风险偏好<select v-model="profile.risk"><option>稳健</option><option>均衡</option><option>进取</option></select></label><label>策略<select v-model="profile.mode"><option v-for="m in strategies">{{m}}</option></select></label>
        <label>所属板块<select v-model="profile.sector"><option value="">全部板块</option><option v-for="s in data.sectors">{{s.name}}</option></select></label>
        <label>偏好周期<select v-model.number="profile.period"><option v-for="n in [3,5,7]" :value="n">{{n}} 交易日</option></select></label>
        <label>最低流通市值（亿）<input type="number" min="0" v-model.number="profile.min" placeholder="不限"></label><label>最高流通市值（亿）<input type="number" min="0" v-model.number="profile.max" placeholder="不限"></label>
        <label>展示数量<select v-model.number="profile.count"><option v-for="n in [5,10,15]">{{n}}</option></select></label></div>
        <button class="ai-primary" @click="select('')">查看个人名单</button>
        <button @click="sync" :disabled="data.job.running">补齐沪深北近 110 天日线</button>
        <p>稳健：低风险且 ≥65 分；均衡：≥60 分；进取：≥58 分。弱势统一 ≥68 分。恐慌不入选。权重按可用数据归一化，覆盖率是可用权重之和。</p>
        <p>个股权重：板块 15、资金 20、技术 15、量能 10、事件 15、海外 10、基本面 10、位置 5。本地公式为估算，不是实测资金流。北交所使用独立盘后日线，历史不足只供检索。</p>
        <p>模型风险复核 <strong v-if="data.modelStatus?.name">{{data.modelStatus.name}}</strong>：{{data.modelStatus?.enabled?(data.modelStatus.enterprise?'企业模式已启用 · 每交易日 10 个研判时段，非空正式名单另复核一次':'已启用 · 每日最多一次'):data.modelStatus?.configured?'已配置 · 等待有效预算，自动调用已暂停':'未配置 · 仅本地量化'}}</p>
        <p>07:30、08:30、09:25、10:30、11:35、13:30、14:30、15:30、20:30、22:30 定时研判。无有效行情不生成，不改分或下单。</p>
      </section>
    </template>
  </main>`,
};
