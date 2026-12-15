/* AlertaDengue Perú · versión para GitHub Pages
   GitHub Pages no ejecuta Python, así que este archivo reemplaza a app.py:
   responde /api/... dentro del navegador con el mismo modelo (los dos Random Forest).
   app.js no cambia: sigue pidiendo los datos igual que con Flask. */
(() => {
  const EDITABLES = ['casos_ult1', 'casos_ult4', 'casos_ult8', 'casos_4_antes', 'mismo_periodo_1a',
    'mismo_periodo_2a', 'mismo_periodo_3a', 'dep_ult4', 'dep_4_antes'];
  const pedir = window.fetch.bind(window);
  const bajar = async ruta => {
    const r = await pedir(ruta);
    if (!r.ok) throw new Error(`No se pudo cargar ${ruta}`);
    return r;
  };
  const responder = (datos, status = 200) =>
    new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });

  // Se descargan una sola vez; si algo falla, se vuelve a intentar en el siguiente pedido
  const unaVez = f => { let p; return () => (p ??= f().catch(e => { p = null; throw e; })); };
  const resumen = unaVez(async () => (await bajar('datos/resumen.json')).json());
  const modelo = unaVez(async () => {
    const [indice, bytes] = await Promise.all([
      bajar('modelo/bosques.json').then(r => r.json()),
      bajar('modelo/bosques.bin').then(r => r.arrayBuffer())
    ]);
    const n = indice.nodos;
    return {
      indice,
      valor: new Float32Array(bytes, 0, n),          // umbral del nodo, o respuesta si es una hoja
      salto: new Uint16Array(bytes, 4 * n, n),       // a cuántos nodos está la rama derecha
      variable: new Int8Array(bytes, 6 * n, n)       // qué variable mira (-1 = hoja)
    };
  });

  // Promedio de las respuestas de todos los árboles de un bosque
  function bosque(m, nombre, x) {
    const raices = m.indice.bosques[nombre];
    let suma = 0;
    for (let i of raices) {
      while (m.variable[i] >= 0) i += x[m.variable[i]] <= m.valor[i] ? 1 : m.salto[i];
      suma += m.valor[i];
    }
    return suma / raices.length;
  }

  // Igual que completar() en app.py
  function completar(base, valores, variables) {
    const x = {};
    variables.forEach(v => { x[v] = base[v]; });
    Object.assign(x, valores);
    const cambio = {};
    EDITABLES.forEach(v => { cambio[v] = valores[v] - base[v]; });
    if (EDITABLES.some(v => cambio[v] !== 0)) {
      const { log1p, max, min } = Math;
      for (const v of ['prov_ult4', 'nac_ult4']) x[v] = max(x[v] + cambio.casos_ult4, 0);
      for (const v of ['casos_ult26', 'casos_ult52']) x[v] = max(x[v] + cambio.casos_ult8, 0);
      x.media_hist = max(x.media_hist + (cambio.mismo_periodo_1a + cambio.mismo_periodo_2a + cambio.mismo_periodo_3a) / 5, 0);
      const resto = base.casos_ult4 - base.casos_ult1;
      const parte = resto > 0 ? (base.ult2 - base.casos_ult1) / resto : 1 / 3;
      x.ult2 = min(x.casos_ult1 + parte * max(x.casos_ult4 - x.casos_ult1, 0), max(x.casos_ult4, x.casos_ult1));
      x.c_cre2 = log1p(x.ult2) - log1p(max(x.casos_ult4 - x.ult2, 0));
      x.c_cre4 = log1p(x.casos_ult4) - log1p(x.casos_4_antes);
      x.d_cre4 = log1p(x.dep_ult4) - log1p(x.dep_4_antes);
    }
    return x;
  }

  function nivelDeRiesgo(pred, q1, q2, q3) {
    if (pred > q3 && pred >= 5) return 'Epidemia';
    if (pred > q2 && pred >= 3) return 'Alarma';
    if (pred > q1 && pred >= 1) return 'Seguridad';
    return 'Éxito';
  }

  async function predecir(datos) {
    const { info, distritos } = await resumen();
    const fila = distritos.find(d => d.ubigeo === String(datos.ubigeo ?? ''));
    if (!fila) return responder({ error: 'No encontramos ese distrito. Elige uno de la lista.' }, 400);

    const valores = {};
    for (const v of EDITABLES) {
      const dato = v in datos ? datos[v] : fila[v];
      valores[v] = dato === null || String(dato).trim() === '' ? NaN : Number(dato);
    }
    if (Object.values(valores).some(v => !Number.isFinite(v))) return responder({ error: 'Revisa los campos: todos deben ser números.' }, 400);
    if (Object.values(valores).some(v => v < 0)) return responder({ error: 'Los casos no pueden ser negativos.' }, 400);

    const m = await modelo();
    const variables = info.variables.map(v => v.id), enLog = new Set(info.variables_log);
    const x = completar(fila, valores, variables);
    const X = Float32Array.from(variables, v => enLog.has(v) ? Math.log1p(Math.max(x[v], 0)) : x[v]);
    const nivel = bosque(m, 'raiz', X) ** 2;
    const crecimiento = Math.max(bosque(m, 'crecimiento', X) * (x.casos_ult4 + 1) - 1, 0);
    const ajuste = info.ajuste_enero ?? { factor: 1, desde_semana: 99 };   // corrección de diciembre a enero
    const factor = fila.semana >= ajuste.desde_semana ? ajuste.factor : 1;
    const pred = Number(((nivel + crecimiento) / 2 * factor).toFixed(1));
    return responder({
      prediccion: pred,
      riesgo: nivelDeRiesgo(pred, fila.q1, fila.q2, fila.q3),
      umbrales: { q1: fila.q1, q2: fila.q2, q3: fila.q3 },
      casos_ult4: valores.casos_ult4
    });
  }

  window.fetch = async (ruta, opciones) => {
    if (ruta === '/api/resumen') return responder(await resumen());
    if (ruta === '/api/historico') return pedir('datos/historico.json');
    if (ruta === '/api/predecir') return predecir(JSON.parse(opciones.body));
    if (typeof ruta === 'string' && ruta.startsWith('/datos/')) return pedir(ruta.slice(1));
    return pedir(ruta, opciones);
  };

  modelo().catch(() => {});     // lo va descargando mientras se ve la portada
})();
