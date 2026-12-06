Nexus Voice AI (RVC) — установка окружения
===========================================

Скрипты sidecar.py и rvc_stream.py входят в поставку. Для настоящего
преобразования голоса нужен Python 3.10+ и зависимости (все MIT/BSD):

    cd <папка программы>\tools\ai-sidecar
    python -m venv .venv
    .venv\Scripts\python.exe -m pip install -r requirements.txt

Затем в Nexus-Mixer откройте вкладку Voice AI и нажмите «Запустить sidecar»:
приложение найдёт .venv рядом с sidecar.py и подключится к нему автоматически.

Диагностика:
  .venv\Scripts\python.exe sidecar.py --backend passthrough  — транспорт без моделей
  .venv\Scripts\python.exe test_sidecar.py --with-onnx       — самопроверка
  Кнопка «Диагностика» в панели Voice AI показывает недостающие модули.

Если Python не установлен — установите его с python.org (галочка «Add to PATH»).
Без окружения кнопка запуска покажет точную причину (включая вывод процесса).
