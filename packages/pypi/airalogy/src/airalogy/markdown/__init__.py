"""
AIMD parser and utilities.

This module provides comprehensive parsing, validation, and model generation
for AIMD documents.
"""

from .ast_nodes import (
    AssignerBlockNode,
    CheckNode,
    TaskNode,
    CiteNode,
    CollectorsNode,
    ConnectorsNode,
    MediaNode,
    ReferenceNode,
    RefFigNode,
    RefMediaNode,
    RefStepNode,
    RefVarNode,
    QuizNode,
    StepNode,
    VarNode,
    VarTableNode,
    WorkflowNode,
)
from .errors import (
    DuplicateNameError,
    ErrorCollector,
    InvalidNameError,
    InvalidSyntaxError,
    TypeAnnotationError,
)
from .lexer import Lexer
from .model_generator import generate_model
from .parser import AimdParser, extract_assigner_blocks, parse_aimd
from .parser.connectors import parse_connectors_content
from .parser.collectors import parse_collectors_content
from .parser.workflow import is_aimd_workflow_reference, parse_workflow_content
from .tokens import Position, Token, TokenType
from .get import get_airalogy_image_ids
from .validator import AimdValidator, ValidationError, validate_aimd

__all__ = [
    # Parser
    "AimdParser",
    "Lexer",
    "Token",
    "TokenType",
    "Position",
    "parse_aimd",
    "extract_assigner_blocks",
    # AST nodes
    "VarNode",
    "QuizNode",
    "VarTableNode",
    "StepNode",
    "CheckNode",
    "TaskNode",
    "RefVarNode",
    "RefStepNode",
    "RefFigNode",
    "RefMediaNode",
    "MediaNode",
    "CiteNode",
    "CollectorsNode",
    "ConnectorsNode",
    "ReferenceNode",
    "AssignerBlockNode",
    "WorkflowNode",
    "parse_connectors_content",
    "parse_collectors_content",
    "parse_workflow_content",
    "is_aimd_workflow_reference",
    # Errors
    "InvalidNameError",
    "DuplicateNameError",
    "InvalidSyntaxError",
    "TypeAnnotationError",
    "ErrorCollector",
    # Validation
    "AimdValidator",
    "ValidationError",
    "validate_aimd",
    # Model generation
    "generate_model",
    # Markdown helpers
    "get_airalogy_image_ids",
]
