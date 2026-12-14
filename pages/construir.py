"""
Crea la versión de la web para GitHub Pages, que no necesita servidor.
Uso:  python pages/construir.py              -> la deja en la carpeta sitio/
      python pages/construir.py --publicar   -> además la sube a GitHub (rama gh-pages)

Copia la página, el diseño y los datos, y convierte los dos Random Forest a un archivo
que el navegador puede leer (lo usa pages/servidor.js, que reemplaza a app.py).
"""
import json, os, re, shutil, subprocess, sys
from pathlib import Path

import numpy as np

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE))
import app as web

SITIO = BASE / 'sitio'
if SITIO.exists():
    shutil.rmtree(SITIO)
(SITIO / 'modelo').mkdir(parents=True, exist_ok=True)
(SITIO / '.nojekyll').touch()
(SITIO / '.gitattributes').write_text('* -text\n')

# 1. Página y diseño. Las rutas pasan a ser relativas, porque Pages publica en una subcarpeta
shutil.copytree(BASE / 'static', SITIO / 'static')
cliente = web.app.test_client()
html = cliente.get('/').get_data(as_text=True)
html = re.sub(r'(src|href)="/static/', r'\1="static/', html)
marca = '<script src="static/js/app.js"></script>'
assert html.count(marca) == 1, 'No encontré dónde se carga app.js'
html = html.replace(marca, '<script src="static/js/servidor.js"></script>\n' + marca)
(SITIO / 'index.html').write_text(html, encoding='utf-8')
shutil.copy(BASE / 'pages' / 'servidor.js', SITIO / 'static' / 'js')
js = SITIO / 'static' / 'js' / 'app.js'
js.write_text(js.read_text(encoding='utf-8').replace('Revisa que el servidor esté encendido.', 'Revisa tu conexión a internet.'), encoding='utf-8')

# 2. Datos
(SITIO / 'datos').mkdir()
for f in ('historico.json', 'validacion_enero_2026.json', 'peru_distritos.geojson', 'peru_departamentos.geojson'):
    shutil.copy(BASE / 'datos' / f, SITIO / 'datos')
(SITIO / 'datos' / 'resumen.json').write_bytes(cliente.get('/api/resumen').data)

# 3. Modelo: todos los árboles, uno detrás de otro
valor, salto, variable, bosques, inicio = [], [], [], {}, 0
for nombre in ('raiz', 'crecimiento'):
    bosques[nombre] = []
    for arbol in web.modelo[nombre].estimators_:
        t = arbol.tree_
        i, hoja = np.arange(t.node_count), t.children_left == -1
        assert (t.children_left[~hoja] == i[~hoja] + 1).all()          # la rama izquierda es el nodo siguiente
        derecha = np.where(hoja, 0, t.children_right - i)
        assert derecha.max() < 65536
        # El umbral se redondea hacia abajo para que "x <= umbral" dé lo mismo que en scikit-learn
        umbral = t.threshold.astype('<f4')
        umbral = np.where(umbral > t.threshold, np.nextafter(umbral, np.float32(-np.inf)), umbral)
        valor.append(np.where(hoja, t.value[:, 0, 0], umbral).astype('<f4'))
        salto.append(derecha.astype('<u2'))
        variable.append(np.where(hoja, -1, t.feature).astype('i1'))
        bosques[nombre].append(inicio)
        inicio += t.node_count
(SITIO / 'modelo' / 'bosques.bin').write_bytes(b''.join(np.concatenate(a).tobytes() for a in (valor, salto, variable)))
(SITIO / 'modelo' / 'bosques.json').write_text(json.dumps({'nodos': inicio, 'bosques': bosques}))

print(f'Listo: {SITIO} ({sum(f.stat().st_size for f in SITIO.rglob("*") if f.is_file()) / 1e6:.1f} MB)')

# 4. Publicar: guarda sitio/ en la rama gh-pages, sin tocar la rama main
if '--publicar' in sys.argv:
    indice = BASE / '.git' / 'indice-pages'
    indice.unlink(missing_ok=True)

    def git(*args):
        return subprocess.run(['git', *args], cwd=BASE, check=True, text=True, stdout=subprocess.PIPE,
                              env={**os.environ, 'GIT_INDEX_FILE': str(indice)}).stdout.strip()

    git('--work-tree', str(SITIO), 'add', '-A', '.')
    remota = git('ls-remote', 'origin', 'refs/heads/gh-pages').split()
    if remota:
        git('fetch', '-q', 'origin', 'gh-pages')
    commit = git('commit-tree', git('write-tree'), *(['-p', remota[0]] if remota else []), '-m', 'Publicar la web en GitHub Pages')
    git('push', 'origin', f'{commit}:refs/heads/gh-pages')
    indice.unlink(missing_ok=True)
    print('Publicado. GitHub tarda uno o dos minutos en actualizar la página.')
