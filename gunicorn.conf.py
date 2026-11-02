# All external requests go through nginx's request buffering and read timeouts.
bind = '127.0.0.1:5679'
# server.py uses an in-process lock for its JSON store; keep one process.
workers = 1
threads = 4
worker_connections = 128
timeout = 30
graceful_timeout = 10
keepalive = 2
accesslog = '-'
errorlog = '-'
