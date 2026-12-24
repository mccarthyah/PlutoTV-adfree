# TEMPORARY. Prints a result file as annotations, the only output readable without the log files.
import sys
text = open(sys.argv[1]).read()
for i in range(0, min(len(text), 36000), 3600):
    part = text[i:i + 3600].replace('%', '%25').replace('\r', '').replace('\n', '%0A')
    print(f'::notice title={sys.argv[2]} {i // 3600:02d}::{part}')
