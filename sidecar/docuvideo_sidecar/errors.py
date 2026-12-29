class SidecarError(Exception):
    def __init__(self, code, message, detail=None):
        super().__init__(message)
        self.code = code
        self.detail = detail

    def as_dict(self):
        error = {"code": self.code, "message": str(self)}
        if self.detail is not None:
            error["detail"] = self.detail
        return error


def require(condition, message, code="BAD_REQUEST"):
    if not condition:
        raise SidecarError(code, message)
