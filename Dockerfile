# Imagen para publicar la web en Hugging Face Spaces (o cualquier servicio con Docker)
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
# Hugging Face Spaces espera la aplicación en el puerto 7860
EXPOSE 7860
CMD ["gunicorn", "-b", "0.0.0.0:7860", "-w", "2", "app:app"]
