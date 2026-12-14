---
title: AlertaDengue Perú
sdk: docker
app_port: 7860
---

# AlertaDengue Perú

Web que pronostica los casos de dengue de las próximas 4 semanas en 498 distritos del Perú,
con un modelo **Random Forest** entrenado en Google Colab con los datos abiertos del CDC-MINSA
(2010–2025). A cada distrito le asigna un nivel de riesgo según su canal endémico
(éxito, seguridad, alarma o epidemia) y recomienda qué hacer.

> Las líneas de arriba, entre `---`, las necesita Hugging Face Spaces. No las borres.

Proyecto del curso Taller de Ingeniería de Sistemas (IS-544), UNSCH.
Equipo: Cristhian Alexis Bermudo Coronado y Ralph Cristian Anchayhua Quispe.

---

## Qué hay en cada carpeta

```
alertadengue/
├── app.py                      Servidor Flask: carga el modelo y responde las predicciones
├── requirements.txt            Librerías de Python que necesita el servidor
├── Dockerfile                  Receta para publicarlo en Hugging Face Spaces
├── modelo/
│   ├── rf_dengue.joblib        Los dos Random Forest que se promedian
│   └── info_modelo.json        Variables, métricas e importancia de variables
├── datos/
│   ├── estado_actual.csv       Última semana de cada distrito (llena el formulario y el mapa)
│   ├── historico.json          Casos reales y predichos de 2024 y 2025
│   ├── peru_distritos.geojson  Mapa de distritos
│   └── peru_departamentos.geojson
├── templates/index.html        La página web
├── static/css/estilos.css      El diseño
├── static/js/app.js            Mapas, gráfico y formulario
├── static/vendor/              D3 y Chart.js (incluidos, funcionan sin internet)
├── validacion/                 Comparación con los casos reales de enero de 2026
├── colab/AlertaDengue_modelo_mejorado.ipynb   El modelo explicado paso a paso (Google Colab)
├── colab/entrenar_modelo.py    Entrena el modelo actual y actualiza modelo/ y datos/
└── pages/                      Crea la versión sin servidor para GitHub Pages
```

---

## Paso 1. Volver a entrenar el modelo (opcional)

La carpeta ya trae el modelo entrenado, así que puedes saltar al paso 2.
Haz este paso solo si cambias los datos o el modelo, después de instalar las librerías del paso 2:

```bash
python colab/entrenar_modelo.py ruta/dengue_distrito_semana_2010_2025.zip
```

El script actualiza las carpetas `modelo/` y `datos/`. La versión de scikit-learn de `requirements.txt`
debe ser la misma con la que se entrenó el modelo (1.9.1), porque con otra puede no abrir.

El cuaderno `colab/AlertaDengue_modelo_mejorado.ipynb` explica el mismo modelo paso a paso, para leerlo
o ejecutarlo en Google Colab. No actualiza la web.

---

## Paso 2. Ejecutarlo en tu computadora

Necesitas **Python 3.12** (descárgalo de python.org; en Windows marca la casilla *Add Python to PATH*).

Abre una terminal y escribe:

```bash
# 0. Descargar el proyecto
git clone https://github.com/q3ale00-stack/Alerta-Dengue.git
cd Alerta-Dengue

# 1. Crear un entorno virtual (una sola vez)
python -m venv venv

# 2. Activarlo
#    Windows:
venv\Scripts\activate
#    Mac o Linux:
source venv/bin/activate

# 3. Instalar las librerías (una sola vez)
pip install -r requirements.txt

# 4. Encender el servidor
python app.py
```

Abre **http://localhost:5000** en el navegador. Para apagarlo, vuelve a la terminal y presiona `Ctrl + C`.

Si aparece un error al cargar `rf_dengue.joblib`, casi siempre es por la versión de scikit-learn:
instala las librerías otra vez con `pip install -r requirements.txt`.

---

## Versión en GitHub Pages

**https://q3ale00-stack.github.io/Alerta-Dengue/**

GitHub Pages no ejecuta Python. Por eso `pages/construir.py` convierte el modelo a un archivo que lee el
navegador, y `pages/servidor.js` hace las mismas cuentas que `app.py`. Si cambias la web, el modelo o los
datos, vuelve a publicarla con:

```bash
python pages/construir.py --publicar
```

---

## Paso 3. Publicarlo gratis en Hugging Face Spaces

Hugging Face Spaces es gratis, no pide tarjeta y la web no se apaga.

1. Crea una cuenta en huggingface.co.
2. Entra a **New Space** y completa:
   - *Space name*: `alertadengue`
   - *SDK*: **Docker** → plantilla **Blank**
   - *Hardware*: CPU basic (gratis)
   - Visibilidad: Public
3. En el Space, ve a **Files → Add file → Upload files** y arrastra **todo el contenido** de esta carpeta
   (no la carpeta `venv`). El modelo pesa 21 MB; la página lo sube sin problema.
4. Presiona **Commit**. Hugging Face construye la imagen con el `Dockerfile` (tarda unos 3 a 5 minutos).
   Puedes ver el avance en la pestaña **Logs**.
5. Cuando diga *Running*, tu web queda en `https://huggingface.co/spaces/TU_USUARIO/alertadengue`.

### Alternativa: Render

1. Sube la carpeta a un repositorio de GitHub.
2. En render.com: **New → Web Service** → conecta el repositorio.
3. *Build command*: `pip install -r requirements.txt`
4. *Start command*: `gunicorn app:app`
5. Plan **Free**. Ten en cuenta que en el plan gratis la web se duerme tras 15 minutos sin visitas
   y tarda cerca de un minuto en despertar.

---

## Cómo funciona la predicción

El formulario envía al servidor (`POST /api/predecir`) los casos del distrito, los de años anteriores
y los del departamento. `app.py` los transforma igual que en Colab (logaritmo de 1 + casos,
semana del año como seno y coseno), calcula si los casos suben o bajan, promedia las predicciones
de dos Random Forest, y el resultado se compara con el
canal endémico del distrito:

| Nivel | Condición |
|---|---|
| Epidemia | Predicción mayor al cuartil 3 y al menos 5 casos |
| Alarma | Mayor a la mediana y al menos 3 casos |
| Seguridad | Mayor al cuartil 1 y al menos 1 caso |
| Éxito | En cualquier otro caso |

Los cuartiles salen de las mismas semanas de los 5 años anteriores en ese distrito.

### Modelo actual

Probado con 2024 y 2025, sin haberlos visto al entrenar: error medio de 10,1 casos (antes 11,3),
78 % de alertas correctas (antes 82 %) y 81 % de epidemias detectadas (antes 73 %).
Para volver a entrenarlo:

```bash
python colab/entrenar_modelo.py ruta/dengue_distrito_semana_2010_2025.zip
```

## Aviso

Es una herramienta de apoyo para la prevención. No es un diagnóstico médico.

## Fuentes

- Datos: *Vigilancia Epidemiológica de dengue*, CDC Perú – MINSA, Plataforma Nacional de Datos Abiertos.
- Límites de distritos y departamentos: repositorio abierto peru-geojson (GitHub, juaneladio/peru-geojson).
- Librerías: Flask, scikit-learn, pandas, D3 y Chart.js.
