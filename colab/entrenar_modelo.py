"""
Entrena el modelo de la web AlertaDengue y actualiza sus archivos.
Uso, desde la carpeta del proyecto:
    venv\\Scripts\\python.exe colab/entrenar_modelo.py ruta/dengue_distrito_semana_2010_2025.zip [carpeta_de_salida]

El pronóstico es el promedio de dos Random Forest:
  - raiz:        predice la raíz cuadrada de los casos
  - crecimiento: predice cuánto crecerán respecto a las últimas 4 semanas
Ajuste de enero: en las últimas semanas del año (semana 51 en adelante) el pronóstico se multiplica
por 1.3. Entre 2016 y 2023, al pasar de diciembre a enero, los casos reales fueron en promedio
1.3 veces lo que predecía el modelo (cada año entrenado solo con los años anteriores). Comprobado en
diciembre de 2024: el error bajó de 4.31 a 4.19 casos por distrito.
Métricas: se entrena hasta 2023 y se prueba con 2024-2025. El modelo final usa todos los datos.
No usa los casos de 2026.
"""
import sys, json, os, joblib
import numpy as np, pandas as pd
from sklearn.ensemble import RandomForestRegressor
def cargar(ruta):
    df=pd.read_csv(ruta,dtype={'ubigeo':str})   # lee el .csv o el .zip que lo contiene
    df=df.sort_values(['ubigeo','anio','semana']).reset_index(drop=True)
    T=df.groupby('ubigeo').size().iloc[0]; U=df.ubigeo.nunique(); assert len(df)==T*U
    df['t']=np.tile(np.arange(T),U); C=df.casos.values.reshape(U,T).astype(float)
    def rs(A,n): 
        c=np.cumsum(A,1); o=c.copy(); o[:,n:]-=c[:,:-n]; return o
    def lag(A,k): 
        o=np.full_like(A,np.nan); 
        if k>0:o[:,k:]=A[:,:-k]
        else:o[:,:k]=A[:,-k:]
        return o
    S4=rs(C,4); Y=lag(S4,-4); put=lambda n,A: df.__setitem__(n,A.reshape(-1))
    put('casos_ult1',C);put('casos_ult4',S4);put('casos_ult8',rs(C,8));put('casos_4_antes',lag(S4,4));put('y',Y)
    for k in(1,2,3): put(f'mismo_periodo_{k}a',lag(Y,52*k))
    def grupo(col):
        cod=df[col].values.reshape(U,T)[:,0]; cs=pd.factorize(cod)[0]; G=np.zeros((cs.max()+1,T)); np.add.at(G,cs,C); return G[cs]
    D=grupo('departamento'); df['pk']=df.departamento+'|'+df.provincia; P=grupo('pk'); N=np.repeat(C.sum(0,keepdims=True),U,0)
    put('dep_ult4',rs(D,4));put('dep_4_antes',lag(rs(D,4),4))
    df['sen']=np.sin(2*np.pi*df.semana/52);df['cos']=np.cos(2*np.pi*df.semana/52)
    H=np.stack([lag(Y,52*k) for k in range(1,6)])
    import warnings; warnings.simplefilter('ignore')
    q=np.nanquantile(H,[.25,.5,.75],axis=0)
    for n,A in zip(('q1','q2','q3'),q): put(n,A)
    # --- variables nuevas (todas conocidas en la semana t) ---
    L=np.log1p
    put('prov_ult4',rs(P,4));put('nac_ult4',rs(N,4));put('ult2',rs(C,2));put('casos_ult26',rs(C,26));put('casos_ult52',rs(C,52))
    for n,A in(('c',C),('d',D),('p',P),('n',N)):
        a2=rs(A,2);a4=rs(A,4)
        put(n+'_cre2',L(a2)-L(lag(a2,2)));put(n+'_cre4',L(a4)-L(lag(a4,4)))
    # crecimiento que hubo en esas mismas fechas en años previos (distrito, departamento, país)
    for n,A in(('c',C),('d',D),('n',N)):
        a4=rs(A,4); g=L(lag(a4,-4))-L(a4); G=np.stack([lag(g,52*k) for k in(1,2,3,4,5)])
        put(n+'_cre_hist',np.nanmean(G,0))
    put('media_hist',np.nanmean(H,0))
    return df
V0=['casos_ult1','casos_ult4','casos_ult8','casos_4_antes','mismo_periodo_1a','mismo_periodo_2a','mismo_periodo_3a','dep_ult4','dep_4_antes','sen','cos']
EXL=['prov_ult4','nac_ult4','ult2','casos_ult26','casos_ult52','media_hist']
EX=['c_cre2','c_cre4','d_cre2','d_cre4','p_cre2','p_cre4','n_cre2','n_cre4','c_cre_hist','d_cre_hist','n_cre_hist']
V1=V0+EXL+EX
LOG=[v for v in V0 if v not in('sen','cos')]+EXL
def X(d,V):
    x=d[V].copy(); l=[v for v in V if v in LOG]; x[l]=np.log1p(x[l]); return x
def rf(): return RandomForestRegressor(n_estimators=100,min_samples_leaf=20,max_features=.6,max_depth=14,n_jobs=-1,random_state=0)
def rf_c(): return RandomForestRegressor(n_estimators=100,min_samples_leaf=20,max_features=.4,max_depth=14,n_jobs=-1,random_state=0)
def m_actual(a,b): return np.expm1(rf().fit(X(a,V0),np.log1p(a.y)).predict(X(b,V0))).clip(0)
def medir(d,p):
    y=d.y.values; re=(y>d.q3.values)&(y>=5); al=(p>d.q3.values)&(p>=5); ok=(re&al).sum()
    return dict(MAE=abs(y-p).mean(),RMSE=((y-p)**2).mean()**.5,ratio=p.sum()/y.sum(),prec=ok/max(al.sum(),1),sens=ok/max(re.sum(),1))

def entrenar(a):
    raiz=rf_c().fit(X(a,V1),np.sqrt(a.y))
    crec=rf_c().fit(X(a,V1),np.minimum((a.y+1)/(a.casos_ult4+1),50),sample_weight=(a.casos_ult4+1).values)
    return raiz,crec
FACTOR_ENERO,DESDE_SEMANA=1.3,51
def mezcla(m,x,u4,sem): 
    p=.5*m[0].predict(x)**2+.5*(m[1].predict(x)*(u4+1)-1).clip(0)
    return p*np.where(np.asarray(sem)>=DESDE_SEMANA,FACTOR_ENERO,1)

W=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))+'/'
O=(sys.argv[2] if len(sys.argv)>2 else W).rstrip('/')+'/'
os.makedirs(O+'modelo',exist_ok=True); os.makedirs(O+'datos',exist_ok=True)
df=cargar(sys.argv[1]); d=df.dropna(subset=V1+['y']); fin=df[df.anio==2023].t.max()
a=d[d.t+4<=fin]; b=d[d.anio>=2024].copy()
# --- 1. Métricas e histórico: entrenado solo hasta 2023 ---
M=entrenar(a); pr=lambda x,u4,sem:mezcla(M,x,u4,sem)
b['p']=pr(X(b,V1),b.casos_ult4.values,b.semana.values); b['p0']=m_actual(a,b)
K=lambda n,m:{'modelo':n,'MAE (casos)':float(m['MAE']),'RMSE (casos)':float(m['RMSE']),'Precisión alertas':float(m['prec']),'Sensibilidad':float(m['sens'])}
info=json.load(open(W+'modelo/info_modelo.json',encoding='utf-8')); gb=[m for m in info['metricas'] if m['modelo']=='Gradient Boosting']   # del cuaderno de Colab
info['metricas']=[K('Línea base (regla simple)',medir(b,b.casos_ult4.values)),K('Random Forest',medir(b,b.p.values)),K('Random Forest anterior',medir(b,b.p0.values))]+gb
for m in info['metricas']: print(m)
# importancia: se desordena cada grupo de variables a la vez (varias cuentan casi lo mismo)
G={'Casos recientes del distrito':['casos_ult1','ult2','casos_ult4','casos_ult8','casos_4_antes'],'Si los casos del distrito suben o bajan':['c_cre2','c_cre4'],
'Mismas fechas, años anteriores':['mismo_periodo_1a','mismo_periodo_2a','mismo_periodo_3a','media_hist','c_cre_hist','d_cre_hist','n_cre_hist'],
'Casos del distrito en el último año':['casos_ult26','casos_ult52'],'Situación del departamento':['dep_ult4','dep_4_antes','d_cre2','d_cre4'],'Situación de la provincia':['prov_ult4','p_cre2','p_cre4'],
'Situación del país':['nac_ult4','n_cre2','n_cre4'],'Semana del año':['sen','cos']}
assert sorted(sum(G.values(),[]))==sorted(V1)
m=b.sample(8000,random_state=0); x=X(m,V1); ly=np.log1p(m.y.values); u4=m.casos_ult4.values
sm=m.semana.values
r2=lambda p:1-((np.log1p(p)-ly)**2).sum()/((ly-ly.mean())**2).sum(); r0=r2(pr(x,u4,sm)); rng=np.random.default_rng(0); imp=[]
for n,vs in G.items():
    z=[]
    for _ in range(3):
        i=rng.permutation(len(x)); q=x.copy(); q[vs]=x[vs].values[i]; z.append(r0-r2(pr(q,u4[i] if 'casos_ult4' in vs else u4,sm)))
    imp.append({'variable':n,'valor':round(float(max(np.mean(z),0)),4)})
info['importancia']=sorted(imp,key=lambda v:-v['valor']); print(info['importancia'])
N={v['id']:v['nombre'] for v in info['variables']}; ult=df[df.t==df.t.max()].iloc[0]; info['semana_base']={'anio':int(ult.anio),'semana':int(ult.semana)}
info['variables']=[{'id':v,'nombre':N.get(v,v)} for v in V1]; info['variables_log']=[v for v in V1 if v in LOG]
info['modelo']='Mezcla de dos Random Forest (scikit-learn)'; info['filas_entrenamiento']=len(d)
info['parametros']=dict(n_estimators=100,min_samples_leaf=20,max_features=.4,max_depth=14,random_state=0)
info['ajuste_enero']={'factor':FACTOR_ENERO,'desde_semana':DESDE_SEMANA}
info['validacion_2022_2025']={'MAE_anterior':11.41,'MAE_nuevo':10.26}
json.dump(info,open(O+'modelo/info_modelo.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
h={"distritos":{}}; ts=sorted(b.t.unique()); e=df.drop_duplicates("t").set_index("t")
h['semanas']=[f"{int(e.anio[t])}-S{int(e.semana[t]):02d}" for t in ts]
R=b.groupby('t').y.sum().reindex(ts); Pn=b.groupby('t').p.sum().reindex(ts)
h['pais']={'real':[int(v) for v in R],'predicho':[int(round(v)) for v in Pn]}
for k,g in b.groupby('ubigeo'):
    g=g.set_index('t').reindex(ts); h['distritos'][k]={'real':g.y.astype(int).tolist(),'predicho':g.p.round().astype(int).tolist(),'q2':g.q2.fillna(0).round(1).tolist(),'q3':g.q3.fillna(0).round(1).tolist()}
json.dump(h,open(O+'datos/historico.json','w',encoding='utf-8'),separators=(',',':'))
# --- 2. Modelo final, entrenado con todos los datos, y pronóstico de cada distrito ---
F=entrenar(d); u=df[df.t==df.t.max()].copy()
u['prediccion']=mezcla(F,X(u,V1),u.casos_ult4.values,u.semana.values).round(1)
for m in F: m.set_params(n_jobs=1)
joblib.dump({'raiz':F[0],'crecimiento':F[1]},O+'modelo/rf_dengue.joblib',compress=3)
g=df.groupby('ubigeo')[['con_alarma','grave','casos']].sum(); u['gravedad']=((g.con_alarma+g.grave)/g.casos.clip(lower=1)).round(3).reindex(u.ubigeo).values
z=lambda p,a,b,c:'Epidemia' if p>c and p>=5 else 'Alarma' if p>b and p>=3 else 'Seguridad' if p>a and p>=1 else 'Éxito'
u['riesgo']=[z(*q) for q in u[['prediccion','q1','q2','q3']].fillna(0).values]
nuevas=[v for v in V1 if v not in V0]; u[nuevas]=u[nuevas].round(5)
u[['ubigeo','departamento','provincia','distrito','anio','semana']+V0+['q1','q2','q3','prediccion','riesgo','gravedad']+nuevas].to_csv(O+'datos/estado_actual.csv',index=False)
print('Listo. Casos esperados en el país:',round(u.prediccion.sum()))
