/* =============================================================================
   AlertaDengue Perú · lógica de la página
   1. Carga el resumen del modelo y el estado de cada distrito (/api/resumen)
   2. Dibuja el mapa de riesgo de la portada y el mapa por departamento (D3)
   3. Maneja el predictor: llena el formulario y pide la predicción (/api/predecir)
   4. Dibuja el gráfico real vs. predicho (Chart.js) con /api/historico
   5. Llena el ranking, la importancia de variables y la tabla de métricas
   ============================================================================= */
(() => {
  'use strict';

  // --- Constantes y utilidades ------------------------------------------------
  const COLOR = {               // mismos colores que en estilos.css
    'Epidemia': '#FF4D6D', 'Alarma': '#FFB547', 'Seguridad': '#2DD4BF', 'Éxito': '#283E6B',
    sinDatos: '#161C36', agua: '#9B7BFF', tinta: '#ECEEFB', gris: '#8D95B8', linea: 'rgba(129, 140, 248, 0.12)'
  };
  const NIVELES = ['Epidemia', 'Alarma', 'Seguridad', 'Éxito'];
  const VARIABLES = ['casos_ult1', 'casos_ult4', 'casos_ult8', 'casos_4_antes', 'mismo_periodo_1a',
                     'mismo_periodo_2a', 'mismo_periodo_3a', 'dep_ult4', 'dep_4_antes'];
  const ACCION = {
    'Epidemia': 'Priorizar fumigación y control larvario, y preparar la atención de febriles.',
    'Alarma': 'Control larvario, recojo de inservibles y búsqueda de febriles.',
    'Seguridad': 'Vigilancia de rutina y mensajes preventivos.',
    'Éxito': 'Vigilancia de rutina.'
  };
  // El dataset guarda los nombres sin tildes; los corregimos solo para mostrarlos
  const TILDES = { 'San Martin': 'San Martín', 'Huanuco': 'Huánuco', 'Junin': 'Junín', 'Ancash': 'Áncash',
                   'Madre De Dios': 'Madre de Dios', 'Apurimac': 'Apurímac' };
  const dep = d => TILDES[d] || d;
  const $ = id => document.getElementById(id);
  const num = n => Math.round(n).toLocaleString('es-PE');
  const normalizar = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

  let distritos = [];          // estado actual de cada distrito
  let porUbigeo = new Map();
  let elegido = null;          // distrito que está en el predictor
  let graficoHistorico = null;

  // --- 0. Vistas: se muestra una sola sección según el # (por ejemplo #predictor) --
  const VISTAS = [...document.querySelectorAll('main > section')].map(s => s.id);
  const SUBTITULO = {
    inicio: 'Pronóstico de dengue por distrito', predictor: 'Prueba escenarios para un distrito',
    historico: 'Casos reales frente a lo que predijo el modelo', zonas: 'Dónde enviar primero las brigadas',
    modelo: 'Datos, modelo y precisión', prevencion: 'Qué hacer en cada nivel de riesgo'
  };
  function mostrarVista() {
    const pedido = location.hash.slice(1);
    const id = VISTAS.includes(pedido) ? pedido : 'inicio';
    document.querySelectorAll('main > section').forEach(s => s.classList.toggle('activa', s.id === id));
    document.querySelectorAll('.menu a').forEach(a => {
      const activo = a.getAttribute('href') === '#' + id;
      if (activo) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      if (activo) $('vista-titulo').textContent = a.querySelector('span').textContent;
    });
    $('vista-sub').textContent = SUBTITULO[id];
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  window.addEventListener('hashchange', mostrarVista);
  mostrarVista();
  const irA = id => { if (location.hash === '#' + id) mostrarVista(); else location.hash = id; };

  // --- 1. Carga inicial --------------------------------------------------------
  Promise.all([
    fetch('/api/resumen').then(r => r.json()),
    fetch('/datos/peru_distritos.geojson').then(r => r.json()),
    fetch('/datos/peru_departamentos.geojson').then(r => r.json()),
    fetch('/api/historico').then(r => r.json())
  ]).then(([resumen, geoDistritos, geoDepartamentos, historico]) => {
    distritos = resumen.distritos;
    distritos.forEach(d => porUbigeo.set(d.ubigeo, d));
    portada(resumen.info, historico);
    mapaDistritos(geoDistritos, geoDepartamentos);
    prepararPredictor();
    zonas(geoDepartamentos);
    modelo(resumen.info);
    ejemplosDeNivel();
    prepararHistorico(historico);
    validacion();
    // Distrito inicial del predictor: el de más casos esperados
    const primero = [...distritos].sort((a, b) => b.prediccion - a.prediccion)[0];
    elegirDistrito(primero.ubigeo);
  }).catch(() => {
    $('titular').textContent = 'No se pudo cargar el pronóstico. Enciende el servidor y recarga la página.';
  });

  // --- 2. Portada: titular con la conclusión y cifras del pronóstico ------------
  // Línea pequeña (sparkline) a partir de una serie de números
  function sparkline(serie, color) {
    const W = 120, H = 36, mx = Math.max(...serie), mn = Math.min(...serie);
    const pts = serie.map((v, i) => [i / (serie.length - 1) * W, H - 3 - (v - mn) / ((mx - mn) || 1) * (H - 6)]);
    const linea = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path d="${linea}L${W} ${H}L0 ${H}Z" fill="${color}" opacity=".12"/><path d="${linea}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }
  // Barra pequeña: parte de un total
  const medidor = (parte, total, color) =>
    `<div class="medidor" aria-hidden="true"><i style="width:${Math.max(2, parte / total * 100)}%;background:${color}"></i></div>`;

  // Fechas a partir de la última semana con datos. Las semanas epidemiológicas van de domingo a
  // sábado, y la semana 1 es la que contiene el 4 de enero.
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  let rangoCorto = () => '';                     // rangoCorto(-4, 0): las 4 semanas que terminan en el último dato
  function ponerFechas(b) {
    const DIA = 86400000, cuatro = new Date(Date.UTC(b.anio, 0, 4));
    const corte = cuatro.getTime() + (b.semana * 7 - cuatro.getUTCDay()) * DIA;   // domingo siguiente al último dato
    const dias = (desde, hasta) => [new Date(corte + desde * 7 * DIA), new Date(corte + (hasta * 7 - 1) * DIA)];
    const mes = d => MESES[d.getUTCMonth()];
    const [i, f] = dias(0, 4);
    const largo = `${i.getUTCDate()}${mes(i) === mes(f) ? '' : ` de ${mes(i)}`} al ${f.getUTCDate()} de ${mes(f)} de ${f.getUTCFullYear()}`;
    rangoCorto = (desde, hasta) => {
      const [x, y] = dias(desde, hasta), c = d => `${d.getUTCDate()} ${mes(d).slice(0, 3)}`;
      return `${c(x)} – ${c(y)}` + (hasta < -40 ? ` ${y.getUTCFullYear()}` : '');
    };
    $('pastilla-semana').lastChild.textContent = largo;
    document.querySelectorAll('[data-periodo]').forEach(e => { e.textContent = largo; });
    document.querySelectorAll('[data-rango]').forEach(e => { e.textContent = rangoCorto(...e.dataset.rango.split(',').map(Number)); });
    $('anios-normal').textContent = `${i.getUTCFullYear() - 5} a ${i.getUTCFullYear() - 1}`;
  }

  function portada(info, historico) {
    const b = info.semana_base;
    ponerFechas(b);
    const enRiesgo = distritos.filter(d => d.riesgo === 'Epidemia' || d.riesgo === 'Alarma');
    const conteo = d3.rollups(enRiesgo, v => v.length, d => d.departamento).sort((a, b) => b[1] - a[1]);
    const [d1, d2] = conteo.map(c => dep(c[0]));
    $('titular').textContent = d2 ? `El riesgo se concentra en ${d1} y ${d2}` : `El riesgo se concentra en ${d1}`;
    const cuenta = n => distritos.filter(d => d.riesgo === n).length;
    const total = d3.sum(distritos, d => d.prediccion);
    const antes = d3.sum(distritos, d => d.casos_ult4);
    const cambio = antes > 0 ? (total - antes) / antes : 0;
    const rf = info.metricas.find(m => m.modelo === 'Random Forest');
    const base = info.metricas.find(m => m.modelo.startsWith('L'));
    const dec = v => v.toFixed(1).replace('.', ',');
    const icono = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
    const tarjetas = [
      { c: 'violeta', i: '<path d="M3 17l5-6 4 3 6-8 3 3"/>', t: 'Casos esperados', v: num(total),
        d: `${cambio >= 0 ? '▲' : '▼'} ${Math.round(Math.abs(cambio) * 100)} % frente a las últimas 4 semanas`, sube: cambio >= 0,
        g: sparkline(historico.pais.real.slice(-16), '#9B7BFF') },
      { c: 'rojo', i: '<path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17v.5"/>', t: 'Distritos en epidemia', v: cuenta('Epidemia'),
        d: `de ${distritos.length} distritos vigilados`, g: medidor(cuenta('Epidemia'), distritos.length, COLOR['Epidemia']) },
      { c: 'ambar', i: '<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16v.5"/>', t: 'Distritos en alarma', v: cuenta('Alarma'),
        d: `de ${distritos.length} distritos vigilados`, g: medidor(cuenta('Alarma'), distritos.length, COLOR['Alarma']) },
      { c: 'cian', i: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>', t: 'Error medio del modelo', v: `${dec(rf['MAE (casos)'])} casos`,
        d: `▼ frente a ${dec(base['MAE (casos)'])} de la regla simple`, sube: false, bueno: true,
        g: medidor(rf['MAE (casos)'], base['MAE (casos)'], COLOR['Seguridad']) }
    ];
    $('kpis').innerHTML = tarjetas.map(k => `
      <article class="kpi kpi-${k.c}">
        <span class="kpi-icono">${icono(k.i)}</span>
        <p class="kpi-titulo">${k.t}</p>
        <p class="kpi-valor">${k.v}</p>
        <div class="kpi-pie"><p class="kpi-detalle${k.bueno ? ' bueno' : k.sube ? ' sube' : ''}">${k.d}</p>${k.g}</div>
      </article>`).join('');
    $('leyenda-mapa').innerHTML = NIVELES.map(n =>
      `<li><i style="background:${COLOR[n]}"></i>${n} <b>${cuenta(n)}</b></li>`).join('') +
      `<li><i style="background:${COLOR.sinDatos}"></i>Sin datos</li>`;

    // Distritos con más casos esperados, como tarjetas con barra de proporción
    const top = [...distritos].sort((a, b) => b.prediccion - a.prediccion).slice(0, 5);
    const maxTop = top[0].prediccion;
    const iniciales = t => t.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase();
    $('top-distritos').innerHTML = top.map(d => `
      <li><button type="button" data-ubigeo="${d.ubigeo}">
        <span class="avatar" style="--c:${COLOR[d.riesgo]}">${iniciales(d.distrito)}</span>
        <span class="top-nombre"><b>${d.distrito}</b><small>${dep(d.departamento)} · ${d.riesgo}</small>
          <span class="top-barra"><i style="width:${d.prediccion / maxTop * 100}%;background:${COLOR[d.riesgo]}"></i></span></span>
        <span class="top-valor"><b>${num(d.prediccion)}</b><small>casos</small></span>
      </button></li>`).join('');
    $('top-distritos').addEventListener('click', e => {
      const bt = e.target.closest('button[data-ubigeo]'); if (bt) { elegirDistrito(bt.dataset.ubigeo); irA('predictor'); }
    });

    // Barra lateral: departamentos con más casos esperados y total de distritos en riesgo
    const porDep = d3.rollups(distritos, v => d3.sum(v, d => d.prediccion), d => d.departamento)
      .sort((a, b) => b[1] - a[1]).slice(0, 5);
    const tonos = ['#9B7BFF', '#2DD4BF', '#FF8A3D', '#FF4D6D', '#38BDF8'];
    $('lista-deps').innerHTML = porDep.map(([n, v], i) => `
      <li><a href="#zonas"><span class="avatar avatar-chico" style="--c:${tonos[i]}">${iniciales(dep(n))}</span>
      <span>${dep(n)}</span><b>${num(v)}</b></a></li>`).join('');
    $('insignia-zonas').textContent = enRiesgo.length;
  }

  // --- 3. Mapa de distritos (portada) --------------------------------------------
  function mapaDistritos(geo, geoDep) {
    const caja = $('mapa-distritos'), tooltip = $('tooltip');
    const W = 500, H = 625;
    const proyeccion = d3.geoMercator().fitSize([W, H], geoDep);
    const ruta = d3.geoPath(proyeccion);
    const svg = d3.select(caja).append('svg').attr('viewBox', `0 0 ${W} ${H}`);

    svg.append('g').selectAll('path').data(geo.features).join('path')
      .attr('d', ruta)
      .attr('fill', f => { const d = porUbigeo.get(f.properties.ubigeo); return d ? COLOR[d.riesgo] : COLOR.sinDatos; })
      .attr('class', f => porUbigeo.has(f.properties.ubigeo) ? 'con-datos' : null)
      .attr('data-ubigeo', f => f.properties.ubigeo)
      .on('mousemove', (ev, f) => {
        const d = porUbigeo.get(f.properties.ubigeo); if (!d) return;
        const r = caja.getBoundingClientRect();
        tooltip.hidden = false;
        tooltip.innerHTML = `<strong>${d.distrito}</strong>${dep(d.departamento)}<br>${num(d.prediccion)} casos esperados · ${d.riesgo}`;
        tooltip.style.left = Math.min(ev.clientX - r.left + 14, r.width - 220) + 'px';
        tooltip.style.top = (ev.clientY - r.top + 14) + 'px';
      })
      .on('mouseleave', () => { tooltip.hidden = true; })
      .on('click', (ev, f) => {
        if (!porUbigeo.has(f.properties.ubigeo)) return;
        elegirDistrito(f.properties.ubigeo);
        irA('predictor');
      });

    // Contorno de los departamentos encima, para ubicarse
    svg.append('g').selectAll('path').data(geoDep.features).join('path').attr('d', ruta).attr('class', 'contorno');

    // Etiquetas solo de los departamentos con distritos en epidemia
    const conEpidemia = new Set(distritos.filter(d => d.riesgo === 'Epidemia').map(d => normalizar(d.departamento)));
    svg.append('g').selectAll('text')
      .data(geoDep.features.filter(f => conEpidemia.has(normalizar(f.properties.departamento))))
      .join('text').attr('class', 'etiqueta-mapa')
      .attr('transform', f => `translate(${ruta.centroid(f)})`).attr('text-anchor', 'middle')
      .text(f => dep(f.properties.departamento.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())));
  }

  // --- 4. Predictor -------------------------------------------------------------
  function prepararPredictor() {
    $('lista-distritos').innerHTML = distritos
      .map(d => `<option value="${d.distrito}, ${dep(d.departamento)}">`).join('');
    $('buscar-distrito').addEventListener('change', e => {
      const texto = normalizar(e.target.value);
      const d = distritos.find(x => normalizar(`${x.distrito}, ${dep(x.departamento)}`) === texto)
             || distritos.find(x => normalizar(x.distrito) === texto)
             || distritos.find(x => normalizar(x.distrito).startsWith(texto));
      if (d) elegirDistrito(d.ubigeo);
      else $('ayuda-distrito').textContent = 'No está en la lista. Prueba con otro nombre.';
    });
    // Cada cambio en un número vuelve a pedir la predicción (con una pequeña espera)
    let espera;
    VARIABLES.forEach(v => $(v).addEventListener('input', () => {
      $(v).classList.toggle('cambiado', elegido && Number($(v).value) !== Math.round(elegido[v]));
      clearTimeout(espera); espera = setTimeout(pedirPrediccion, 300);
    }));
    $('restablecer').addEventListener('click', () => elegido && elegirDistrito(elegido.ubigeo));
    // Muestra la barra fija del resultado solo mientras el formulario está en pantalla
    new IntersectionObserver(([e]) => { $('mini').hidden = !e.isIntersecting; }, { threshold: 0.05 })
      .observe($('formulario'));
  }

  function elegirDistrito(ubigeo) {
    const d = porUbigeo.get(ubigeo); if (!d) return;
    elegido = d;
    $('buscar-distrito').value = `${d.distrito}, ${dep(d.departamento)}`;
    $('ayuda-distrito').textContent = `Provincia de ${d.provincia}, ${dep(d.departamento)}.`;
    VARIABLES.forEach(v => { $(v).value = Math.round(d[v]); $(v).classList.remove('cambiado'); });
    $('res-distrito').textContent = `${d.distrito}, ${dep(d.departamento)}`;
    d3.selectAll('#mapa-distritos path').classed('activo', f => f && f.properties && f.properties.ubigeo === ubigeo);
    pedirPrediccion();
  }

  function pedirPrediccion() {
    if (!elegido) return;
    const cuerpo = { ubigeo: elegido.ubigeo };
    VARIABLES.forEach(v => { cuerpo[v] = $(v).value === '' ? 0 : Number($(v).value); });
    fetch('/api/predecir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) })
      .then(r => r.json())
      .then(res => res.error ? mostrarError(res.error) : mostrarResultado(res))
      .catch(() => mostrarError('No se pudo calcular la predicción. Revisa tu conexión a internet.'));
  }

  function mostrarError(texto) { $('res-error').hidden = false; $('res-error').textContent = texto; }

  function mostrarResultado(res) {
    $('res-error').hidden = true;
    const caja = $('resultado');
    caja.dataset.nivel = res.riesgo;
    $('res-casos').textContent = num(res.prediccion);
    $('res-nivel').textContent = res.riesgo;

    // Escala: de 0 al doble del cuartil 3, con los tramos del canal endémico
    const { q1, q2, q3 } = res.umbrales;
    const tope = Math.max(q3 * 2, res.prediccion * 1.15, 10);
    const pct = v => Math.min(100, (v / tope) * 100);
    const tramos = [[q1, COLOR['Éxito']], [q2, COLOR['Seguridad']], [q3, COLOR['Alarma']], [tope, COLOR['Epidemia']]];
    let previo = 0;
    $('escala-tramos').innerHTML = tramos.map(([hasta, c]) => {
      const ancho = Math.max(0, pct(hasta) - pct(previo)); previo = Math.max(previo, hasta);
      return `<span style="width:${ancho}%;background:${c}"></span>`;
    }).join('');
    $('escala-marca').style.left = pct(res.prediccion) + '%';
    let umbral = `Normal aquí: hasta ${num(q2)} casos. Epidemia: más de ${num(q3)}.`;
    // Muchos casos con riesgo bajo parece un error: explicamos que el riesgo es relativo al distrito
    if ((res.riesgo === 'Éxito' || res.riesgo === 'Seguridad') && res.prediccion >= 10) {
      umbral = `Parecen muchos, pero aquí es normal: en estas fechas suele superar los ${num(q2)}. Epidemia: más de ${num(q3)}.`;
    }
    $('res-umbral').textContent = umbral;

    const antes = res.casos_ult4;
    const cambio = antes > 0 ? (res.prediccion - antes) / antes : null;
    const tendencia = cambio === null ? (res.prediccion >= 1 ? 'aparecen casos' : 'sin cambios')
      : cambio > 0.15 ? `sube ${Math.round(cambio * 100)}\u00a0%` : cambio < -0.15 ? `baja ${Math.round(-cambio * 100)}\u00a0%` : 'se mantiene';
    $('res-comparacion').textContent = `Últimas 4 semanas (${rangoCorto(-4, 0)}): ${num(antes)} casos (${tendencia}).`;
    $('res-accion').textContent = ACCION[res.riesgo];
    // Resumen fijo para celulares
    $('mini-casos').textContent = num(res.prediccion);
    $('mini-nivel').textContent = res.riesgo;
    $('mini-punto').style.background = COLOR[res.riesgo];

    // Marca la fila del distrito en el ranking, si está
    document.querySelectorAll('#tabla-ranking tbody tr').forEach(tr =>
      tr.classList.toggle('fila-elegido', tr.dataset.ubigeo === elegido.ubigeo));
  }

  // --- 5. Histórico (Chart.js) -------------------------------------------------
  function prepararHistorico(h) {
    const sel = $('historico-zona');
    const lista = Object.keys(h.distritos).map(u => porUbigeo.get(u)).filter(Boolean)
      .sort((a, b) => a.distrito.localeCompare(b.distrito, 'es'));
    sel.insertAdjacentHTML('beforeend', lista.map(d =>
      `<option value="${d.ubigeo}">${d.distrito} (${dep(d.departamento)})</option>`).join(''));

    Chart.defaults.font.family = '"Atkinson Hyperlegible Next", Verdana, sans-serif';
    Chart.defaults.color = '#8D95B8';
    // Relleno degradado bajo cada línea: del color de la serie a transparente
    const degradado = (hex, alfa) => ctx => {
      const area = ctx.chart.chartArea; if (!area) return 'transparent';
      const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
      g.addColorStop(0, hex + alfa); g.addColorStop(1, hex + '00');
      return g;
    };
    // Brillo suave alrededor de las líneas, como en un monitor
    const brillo = {
      id: 'brillo',
      beforeDatasetDraw(chart, args) {
        const c = chart.ctx; c.save();
        c.shadowColor = chart.data.datasets[args.index].borderColor; c.shadowBlur = 12;
      },
      afterDatasetDraw(chart) { chart.ctx.restore(); }
    };
    Chart.defaults.font.size = 13;
    graficoHistorico = new Chart($('grafico-historico'), {
      type: 'line',
      data: { labels: h.semanas, datasets: [
        { label: 'Casos reales', data: h.pais.real, borderColor: COLOR['Epidemia'], backgroundColor: degradado(COLOR['Epidemia'], '55'), fill: 'origin', borderWidth: 2.5, pointRadius: 0, tension: 0.3 },
        { label: 'Predicción del modelo', data: h.pais.predicho, borderColor: COLOR.agua, backgroundColor: degradado(COLOR.agua, '30'), fill: 'origin', borderWidth: 2.5, pointRadius: 0, tension: 0.3, borderDash: [6, 4] }
      ]},
      plugins: [brillo],
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', align: 'start', labels: { boxWidth: 14, boxHeight: 3, color: '#ECEEFB' } },
          tooltip: { backgroundColor: 'rgba(10, 13, 30, 0.96)', borderColor: 'rgba(129, 140, 248, 0.35)', borderWidth: 1, padding: 10, callbacks: { label: c => `${c.dataset.label}: ${num(c.parsed.y)} casos` } }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 9, maxRotation: 0 } },
          y: { beginAtZero: true, grid: { color: COLOR.linea }, border: { display: false },
               title: { display: true, text: 'casos en las 4 semanas siguientes' },
               ticks: { callback: v => v >= 1000 ? `${(v / 1000).toLocaleString('es-PE')} mil` : num(v) } }
        }
      }
    });
    sel.addEventListener('change', () => {
      const v = sel.value, serie = v === 'pais' ? h.pais : h.distritos[v];
      graficoHistorico.data.datasets[0].data = serie.real;
      graficoHistorico.data.datasets[1].data = serie.predicho;
      graficoHistorico.update();
      $('titulo-historico').textContent = v === 'pais'
        ? 'El modelo anticipó el pico de 2024, aunque con una semana de retraso'
        : `${porUbigeo.get(v).distrito}: casos reales y predichos en 2024 y 2025`;
    });
  }

  // Comprobación de enero de 2026. Si falta el archivo, el panel queda oculto y el resto sigue igual.
  function validacion() {
    fetch('/datos/validacion_enero_2026.json').then(r => { if (!r.ok) throw r; return r.json(); }).then(v => {
      const cifra = (valor, texto) => `<div><dd>${valor}</dd><dt>${texto}</dt></div>`;
      $('val-cifras').innerHTML =
        cifra(`${num(v.pais.predicho)} <small>de ${num(v.pais.real)}</small>`, 'casos previstos en el país') +
        cifra(`${v.aciertos_top10} <small>de 10</small>`, 'distritos con más casos, acertados') +
        cifra(`${v.alertas_cumplidas} <small>de ${v.alertas_dadas}</small>`, 'alertas dadas que se cumplieron') +
        cifra(`${v.alertas_avisadas} <small>de ${v.alertas_reales}</small>`, 'distritos en alerta que sí avisó');
      const mx = Math.max(...v.top.flatMap(t => [t.real, t.predicho]));
      const barra = (clase, n) => `<span class="val-barra"><i class="${clase}" style="width:${n / mx * 100}%"></i><b>${num(n)}</b></span>`;
      const nivel = r => `<span class="etiqueta-nivel"><i style="background:${COLOR[r]}"></i>${r}</span>`;
      $('val-lista').innerHTML = v.top.map(t => {
        const d = porUbigeo.get(t.ubigeo);
        return `<li><span class="val-lugar"><strong>${d.distrito}</strong><span>${dep(d.departamento)}</span></span>
          <span class="val-barras">${barra('val-real', t.real)}${barra('val-pred', t.predicho)}</span>
          <span class="val-riesgo"><span><small>Real</small>${nivel(t.riesgo_real)}</span><span><small>Previsto</small>${nivel(t.riesgo_predicho)}</span></span></li>`;
      }).join('');
      $('val-nota').innerHTML = `Alertas contadas en ${v.distritos_comparados} distritos: el informe oficial solo nombra los que tuvieron más casos en cada departamento. Datos preliminares. Fuente: <a href="${v.fuente}" target="_blank" rel="noopener">CDC-MINSA, corte al 31 de enero de 2026 (semana 4)</a>.`;
      $('validacion').hidden = false;
    }).catch(() => {});
  }

  // --- 6. Zonas: mapa por departamento y ranking --------------------------------
  function zonas(geoDep) {
    const porDep = d3.rollup(distritos, v => d3.sum(v, d => d.prediccion), d => normalizar(d.departamento));
    const maximo = d3.max(porDep.values());
    const escala = d3.scaleSequential([0, maximo], d3.interpolateRgb('#1C2350', '#B49BFF'));
    const W = 420, H = 525;
    const ruta = d3.geoPath(d3.geoMercator().fitSize([W, H], geoDep));
    const svg = d3.select('#mapa-departamentos').append('svg').attr('viewBox', `0 0 ${W} ${H}`);
    svg.selectAll('path').data(geoDep.features).join('path')
      .attr('d', ruta).attr('fill', f => porDep.has(normalizar(f.properties.departamento)) ? escala(porDep.get(normalizar(f.properties.departamento))) : COLOR.sinDatos)
      .append('title').text(f => `${f.properties.departamento}: ${num(porDep.get(normalizar(f.properties.departamento)) || 0)} casos esperados`);
    // Los 4 departamentos con más casos esperados llevan su nombre y cifra
    const top = [...porDep.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(e => e[0]);
    svg.selectAll('text').data(geoDep.features.filter(f => top.includes(normalizar(f.properties.departamento))))
      .join('text').attr('class', 'etiqueta-mapa').attr('text-anchor', 'middle')
      .attr('transform', f => `translate(${ruta.centroid(f)})`)
      .text(f => `${dep(f.properties.departamento.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()))}: ${num(porDep.get(normalizar(f.properties.departamento)))}`);
    const primero = [...porDep.entries()].sort((a, b) => b[1] - a[1])[0];
    $('nota-departamentos').textContent = 'Más brillante: más casos esperados.';
    $('titulo-zonas').textContent = `${dep(distritos.find(d => normalizar(d.departamento) === primero[0]).departamento)} es el departamento con más casos esperados`;

    const filas = distritos.filter(d => d.riesgo === 'Epidemia' || d.riesgo === 'Alarma').sort((a, b) => b.prediccion - a.prediccion);
    document.querySelector('#tabla-ranking tbody').innerHTML = filas.map(d => `
      <tr data-ubigeo="${d.ubigeo}" tabindex="0">
        <td>${d.distrito}<span class="lugar">${d.provincia}, ${dep(d.departamento)}</span></td>
        <td><span class="etiqueta-nivel"><i style="background:${COLOR[d.riesgo]}"></i>${d.riesgo}</span></td>
        <td class="num">${num(d.prediccion)}</td>
        <td class="num">${num(d.casos_ult4)}</td>
      </tr>`).join('');
    document.querySelectorAll('#tabla-ranking tbody tr').forEach(tr => {
      const ir = () => { elegirDistrito(tr.dataset.ubigeo); irA('predictor'); };
      tr.addEventListener('click', ir);
      tr.addEventListener('keydown', e => { if (e.key === 'Enter') ir(); });
    });
  }

  // Dos distritos para comparar: muchos casos sin epidemia y pocos casos con epidemia
  function ejemplosDeNivel() {
    $('ejemplos-nivel').innerHTML = ['220101', '220401'].map(u => porUbigeo.get(u)).filter(Boolean).map(d => `
      <div class="ejemplo">
        <p class="ejemplo-cabeza"><strong>${d.distrito}</strong><span class="etiqueta-nivel"><i style="background:${COLOR[d.riesgo]}"></i>${d.riesgo}</span></p>
        <p class="ejemplo-casos"><b>${num(d.prediccion)}</b> casos esperados</p>
        <p class="nota">Normal aquí: hasta ${num(d.q2)}. Epidemia: más de ${num(d.q3)}.</p>
      </div>`).join('');
  }

  // --- 7. Cómo funciona: importancia y métricas -----------------------------------
  function modelo(info) {
    const imp = info.importancia.slice(0, 7), mx = imp[0].valor;
    $('importancia').innerHTML = imp.map(v => `
      <div class="barra-imp"><span>${v.variable}</span>
      <div class="pista"><div class="relleno" style="width:${Math.max(1.5, v.valor / mx * 100)}%"></div></div></div>`).join('');
    const pc = v => Math.round(v * 100) + ' %';
    const dec = v => v.toFixed(1).replace('.', ',');
    document.querySelector('#tabla-metricas tbody').innerHTML = info.metricas.map(m => `
      <tr class="${m.modelo === 'Random Forest' ? 'elegido' : ''}">
        <td>${m.modelo}${m.modelo === 'Random Forest' ? ' (el que usa esta web)' : ''}</td>
        <td class="num">${dec(m['MAE (casos)'])}</td>
        <td class="num">${pc(m['Precisión alertas'])}</td>
        <td class="num">${pc(m['Sensibilidad'])}</td>
      </tr>`).join('');
  }
})();
