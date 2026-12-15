"""
AlertaDengue Perú · servidor web (Flask)
----------------------------------------
Carga el Random Forest entrenado en Google Colab y expone:
  GET  /                  -> la página web
  GET  /api/resumen       -> datos del modelo, métricas y estado de cada distrito
  GET  /api/historico     -> casos reales y predichos 2024-2025
  POST /api/predecir      -> predice los casos de las próximas 4 semanas
                             a partir de las variables del formulario
Los mapas se sirven como archivos estáticos desde /datos/.
"""
import json
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from flask import Flask, jsonify, request, render_template, send_from_directory

BASE = Path(__file__).resolve().parent
app = Flask(__name__)

# --- 1. Cargar el modelo y los datos una sola vez, al iniciar el servidor ------
modelo = joblib.load(BASE / 'modelo' / 'rf_dengue.joblib')
info = json.loads((BASE / 'modelo' / 'info_modelo.json').read_text(encoding='utf-8'))
estado = pd.read_csv(BASE / 'datos' / 'estado_actual.csv', dtype={'ubigeo': str})
historico = json.loads((BASE / 'datos' / 'historico.json').read_text(encoding='utf-8'))

VARIABLES = [v['id'] for v in info['variables']]                  # el mismo orden que en Colab
EN_LOG = info['variables_log']                                     # las que van en logaritmo
AJUSTE = info.get('ajuste_enero', {'factor': 1, 'desde_semana': 99})  # corrección de diciembre a enero
# Las que se pueden cambiar en el formulario; el resto se deduce de ellas (ver completar)
EDITABLES = ['casos_ult1', 'casos_ult4', 'casos_ult8', 'casos_4_antes', 'mismo_periodo_1a',
             'mismo_periodo_2a', 'mismo_periodo_3a', 'dep_ult4', 'dep_4_antes']


def completar(base: pd.Series, valores: dict) -> dict:
    """Une los datos reales del distrito con los del formulario y ajusta las variables que dependen
    de ellos. Si no se cambia nada, quedan exactamente los datos reales."""
    x = {v: float(base[v]) for v in VARIABLES}
    x.update(valores)
    cambio = {v: valores[v] - float(base[v]) for v in EDITABLES}
    if any(cambio.values()):
        for v in ('prov_ult4', 'nac_ult4'):
            x[v] = max(x[v] + cambio['casos_ult4'], 0)
        for v in ('casos_ult26', 'casos_ult52'):
            x[v] = max(x[v] + cambio['casos_ult8'], 0)
        x['media_hist'] = max(x['media_hist'] + sum(cambio[f'mismo_periodo_{k}a'] for k in (1, 2, 3)) / 5, 0)
        # Últimas 2 semanas: la última más la parte de la anterior que había en los datos reales
        resto = float(base['casos_ult4'] - base['casos_ult1'])
        parte = float(base['ult2'] - base['casos_ult1']) / resto if resto > 0 else 1 / 3
        x['ult2'] = min(x['casos_ult1'] + parte * max(x['casos_ult4'] - x['casos_ult1'], 0),
                        max(x['casos_ult4'], x['casos_ult1']))
        x['c_cre2'] = np.log1p(x['ult2']) - np.log1p(max(x['casos_ult4'] - x['ult2'], 0))
        x['c_cre4'] = np.log1p(x['casos_ult4']) - np.log1p(x['casos_4_antes'])
        x['d_cre4'] = np.log1p(x['dep_ult4']) - np.log1p(x['dep_4_antes'])
    return x


def pronosticar(x: dict, semana: int) -> float:
    """Promedio de dos Random Forest: uno predice la raíz de los casos y otro, cuánto crecerán.
    Desde la semana 51 se multiplica por el ajuste de enero (ver colab/entrenar_modelo.py)."""
    X = pd.DataFrame([x])[VARIABLES].astype(float)
    X[EN_LOG] = np.log1p(X[EN_LOG].clip(lower=0))
    nivel = modelo['raiz'].predict(X)[0] ** 2
    crecimiento = max(modelo['crecimiento'].predict(X)[0] * (x['casos_ult4'] + 1) - 1, 0)
    factor = AJUSTE['factor'] if semana >= AJUSTE['desde_semana'] else 1
    return float((nivel + crecimiento) / 2 * factor)


def nivel_de_riesgo(pred: float, q1: float, q2: float, q3: float) -> str:
    """Semáforo del canal endémico: compara la predicción con lo normal para ese distrito."""
    if pred > q3 and pred >= 5:
        return 'Epidemia'
    if pred > q2 and pred >= 3:
        return 'Alarma'
    if pred > q1 and pred >= 1:
        return 'Seguridad'
    return 'Éxito'


# --- 2. Rutas -----------------------------------------------------------------
@app.get('/')
def inicio():
    return render_template('index.html')


@app.get('/api/resumen')
def resumen():
    """Todo lo que la portada, el mapa y el ranking necesitan en una sola respuesta."""
    distritos = estado.replace({np.nan: None}).to_dict(orient='records')
    return jsonify({'info': info, 'distritos': distritos})


@app.get('/api/historico')
def api_historico():
    return jsonify(historico)


@app.post('/api/predecir')
def predecir():
    """Recibe el ubigeo y las variables del formulario; devuelve casos esperados y riesgo."""
    datos = request.get_json(silent=True) or {}
    fila = estado[estado.ubigeo == str(datos.get('ubigeo', ''))]
    if fila.empty:
        return jsonify({'error': 'No encontramos ese distrito. Elige uno de la lista.'}), 400
    fila = fila.iloc[0]

    # Validamos que los casos sean números positivos
    try:
        valores = {v: float(datos.get(v, fila[v])) for v in EDITABLES}
    except (TypeError, ValueError):
        return jsonify({'error': 'Revisa los campos: todos deben ser números.'}), 400
    if any(v < 0 for v in valores.values()):
        return jsonify({'error': 'Los casos no pueden ser negativos.'}), 400

    pred = round(pronosticar(completar(fila, valores), int(fila.semana)), 1)
    riesgo = nivel_de_riesgo(pred, fila.q1, fila.q2, fila.q3)
    return jsonify({
        'prediccion': pred,
        'riesgo': riesgo,
        'umbrales': {'q1': fila.q1, 'q2': fila.q2, 'q3': fila.q3},
        'casos_ult4': valores['casos_ult4'],
    })


@app.get('/datos/<path:archivo>')
def archivos_datos(archivo):
    """Sirve los mapas (GeoJSON) que usa el navegador."""
    return send_from_directory(BASE / 'datos', archivo)


if __name__ == '__main__':
    # Para desarrollo local: python app.py  ->  http://localhost:5000
    app.run(debug=True, port=5000)
