"""PDFium calls must be serialized even when they use different documents."""
import threading

PDFIUM_LOCK = threading.Lock()
